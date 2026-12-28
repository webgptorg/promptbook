'use strict';
const { request } = require('node:http');
const { connect } = require('node:net');
const WebSocket = require('ws');
const { PROJECT_ORIGIN } = require('./app-protocol.cjs');

/** Limits shared by the engine's live channel and its desktop-only IPC adapter. */
const MAX_FRAME = 64 * 1024;
const MAX_INPUT = 4_096;
const NAME = /^ptbk-live-browser-[0-9a-f-]{36}$/i;
const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Only a canonical viewer for an engine-issued ID may bind the desktop transport. */
function viewerSession(target, popup = false) {
    let url;
    try { url = new URL(target); } catch { return undefined; }
    if (url.origin !== PROJECT_ORIGIN || url.username || url.password || url.hash) return undefined;
    // The inline project Browser page is scoped to its exact selected session, not a general IPC endpoint.
    if (!popup && (url.pathname === '/browser' || url.pathname === '/browser/')) {
        const match = /^\?session=([0-9a-f-]{36})$/i.exec(url.search);
        return match && ID.test(match[1]) ? match[1] : undefined;
    }
    const dedicated = url.search === '?window=1' || url.search === '?window=%221%22';
    if (!dedicated && (popup || url.search)) return undefined;
    const id = url.pathname.startsWith('/browser/') ? url.pathname.slice('/browser/'.length) : '';
    return ID.test(id) ? id : undefined;
}

/** The reserved blank window exists so the launch can stay bound to the user's click. */
function isViewerWindow({ url, frameName, postBody }) {
    return !postBody && NAME.test(frameName) && (url === 'about:blank' || viewerSession(url, true) !== undefined);
}

/** WebSocket frames go over the existing authenticated private pipe, never TCP or a renderer credential. */
function openPipeChannel(endpoint, id, deliver) {
    if (!ID.test(id)) throw new TypeError('Invalid browser session.');
    const socket = new WebSocket(`ws://desktop.localhost/api/v1/live-sessions/${id}/channel`, 'ptbk-live', {
        createConnection: () => connect({ path: endpoint.socketPath }),
        origin: PROJECT_ORIGIN,
        headers: { authorization: 'Bearer ' + endpoint.token },
        maxPayload: MAX_FRAME,
        handshakeTimeout: 5000,
        followRedirects: false,
        perMessageDeflate: false,
    });
    socket.on('error', () => {}); // The subsequent close event lets the viewer reconnect or load the end reason.
    socket.on('open', () => deliver({ type: 'open' }));
    socket.on('close', () => deliver({ type: 'close' }));
    socket.on('message', (data, binary) => {
        deliver({ type: 'message', data: binary ? new Uint8Array(data) : data.toString('utf8') });
    });
    return {
        send(text) {
            if (typeof text === 'string' && Buffer.byteLength(text) <= MAX_INPUT && socket.readyState === WebSocket.OPEN &&
                socket.bufferedAmount <= MAX_FRAME) socket.send(text);
        },
        close() { socket.terminate(); },
    };
}

/** Closing is cancellation. This route never marks sign-in complete or stops the engine. */
function endPipeViewer(endpoint, id) {
    if (!ID.test(id)) return Promise.resolve();
    return new Promise((resolve) => {
        const outgoing = request({ socketPath: endpoint.socketPath, path: `/api/v1/browser-sessions/${id}/end`, method: 'POST',
            headers: { host: 'desktop.localhost', authorization: 'Bearer ' + endpoint.token }, signal: AbortSignal.timeout(5000) },
        (incoming) => { incoming.resume(); incoming.once('close', resolve); });
        outgoing.once('error', resolve);
        outgoing.end();
    });
}

/** Attaches bounded IPC only to registered project views and their dedicated native windows. */
function installLiveBrowserIPC(ipcMain, clipboard, openChannel = openPipeChannel) {
    const views = new Map();
    const disconnect = (view) => {
        const channel = view.channel;
        view.channel = undefined;
        view.clipboardFocus = false;
        channel?.transport.close();
    };
    const currentView = (event) => {
        const view = views.get(event.sender);
        const frame = event.senderFrame;
        if (!view || !frame || frame !== event.sender.mainFrame || !viewerSession(frame.url, view.popup)) return undefined;
        return view;
    };
    ipcMain.on('project-live-browser:open', (event, serial, id) => {
        const view = currentView(event);
        if (!view || !Number.isSafeInteger(serial) || serial < 1 || viewerSession(event.senderFrame.url, view.popup) !== id) return;
        disconnect(view);
        const frame = event.senderFrame;
        const deliver = (message) => {
            if (view.channel?.serial !== serial || view.channel.frame !== frame) return;
            try { frame.send('project-live-browser:event', serial, message); } catch { disconnect(view); }
        };
        try {
            view.channel = { serial, frame, id, transport: openChannel(view.endpoint, id, deliver) };
        } catch { try { frame.send('project-live-browser:event', serial, { type: 'close' }); } catch {} }
    });
    ipcMain.on('project-live-browser:send', (event, serial, text) => {
        const channel = currentView(event)?.channel;
        if (channel && channel.serial === serial && channel.frame === event.senderFrame &&
            viewerSession(event.senderFrame.url) === channel.id) channel.transport.send(text);
    });
    ipcMain.on('project-live-browser:close', (event, serial) => {
        const view = currentView(event);
        if (view?.channel && view.channel.serial === serial && view.channel.frame === event.senderFrame) disconnect(view);
    });
    // Do not widen the project's denied browser permissions. These calls are available only in the registered,
    // focused main-frame viewer, with an attached live channel and the remote canvas focused.
    ipcMain.on('project-live-browser:clipboard-focus', (event, focused) => {
        const view = currentView(event);
        if (view) view.clipboardFocus = focused === true;
    });
    const clipboardView = (event) => {
        const view = currentView(event);
        return view?.clipboardFocus && view.channel && event.sender.isFocused() &&
            view.channel.frame === event.senderFrame && viewerSession(event.senderFrame.url) === view.channel.id;
    };
    ipcMain.handle('project-live-browser:read-clipboard', (event) => {
        if (!clipboardView(event)) throw new Error('Clipboard access outside the focused viewer.');
        const text = clipboard.readText();
        if (Buffer.byteLength(text) > MAX_INPUT) throw new Error('clipboard-too-large');
        return text;
    });
    ipcMain.handle('project-live-browser:write-clipboard', (event, text) => {
        if (!clipboardView(event) || typeof text !== 'string' || Buffer.byteLength(text) > MAX_INPUT)
            throw new Error('Clipboard access outside the focused viewer or invalid text.');
        clipboard.writeText(text);
    });
    return (contents, endpoint, popup = false) => {
        const view = { endpoint, popup, channel: undefined, clipboardFocus: false };
        views.set(contents, view);
        // The macOS Edit menu otherwise consumes Cmd+C/V before the canvas receives keydown. Keep normal
        // native edit accelerators when the virtual address field (or another local control) has focus.
        contents.on('before-input-event', (_event, input) => {
            const shortcut = (input.control !== input.meta) && !input.shift && !input.alt &&
                ['c', 'v'].includes(input.key.toLowerCase());
            contents.setIgnoreMenuShortcuts(Boolean(view.clipboardFocus && view.channel && shortcut));
        });
        // A reload closes the transport only. The previous window and engine session can both stay open.
        contents.on('did-start-navigation', (event) => { if (event.isMainFrame && !event.isSameDocument) disconnect(view); });
        contents.on('did-navigate-in-page', (_event, target, isMainFrame) => {
            if (isMainFrame && viewerSession(target, popup) !== view.channel?.id) disconnect(view);
        });
        contents.on('render-process-gone', () => disconnect(view));
        contents.once('destroyed', () => { disconnect(view); views.delete(contents); });
    };
}

module.exports = { viewerSession, isViewerWindow, openPipeChannel, endPipeViewer, installLiveBrowserIPC };
