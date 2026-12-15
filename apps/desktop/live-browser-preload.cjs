'use strict';
const { contextBridge, ipcRenderer } = require('electron');

let nextSerial = 0;
/** Project renderers can carry live frames for the viewer route. Generic IPC and pipe credentials stay in main. */
contextBridge.exposeInMainWorld('ptbkDesktopLiveBrowser', {
    setClipboardFocus(focused) {
        ipcRenderer.send('project-live-browser:clipboard-focus', focused === true);
    },
    readClipboard() {
        return ipcRenderer.invoke('project-live-browser:read-clipboard');
    },
    writeClipboard(text) {
        if (typeof text !== 'string' || text.length > 4096) return Promise.reject(new Error('Invalid clipboard text.'));
        return ipcRenderer.invoke('project-live-browser:write-clipboard', text);
    },
    open(id, onEvent) {
        const serial = ++nextSerial;
        let closed = false;
        const dispose = () => {
            closed = true;
            ipcRenderer.removeListener('project-live-browser:event', listener);
        };
        const listener = (_event, from, message) => {
            if (from !== serial || closed) return;
            if (message.type === 'close') dispose();
            onEvent(message);
        };
        ipcRenderer.on('project-live-browser:event', listener);
        ipcRenderer.send('project-live-browser:open', serial, id);
        return {
            send(text) {
                if (!closed && typeof text === 'string' && text.length <= 4096) ipcRenderer.send('project-live-browser:send', serial, text);
            },
            close() {
                if (closed) return;
                dispose();
                ipcRenderer.send('project-live-browser:close', serial);
            },
        };
    },
});
