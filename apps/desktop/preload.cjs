'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

/** Match the Console composer limit before reading any in-memory File bytes. */
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

/** Only fixed operations are exposed; raw IPC and Node never reach the renderer or project dashboard. */
contextBridge.exposeInMainWorld('desktop', {
    observe: () => ipcRenderer.invoke('desktop:observe'),
    update: (action) => ipcRenderer.invoke('desktop:update', action),
    updateBarHeight: (height) => ipcRenderer.send('desktop:update-bar-height', height),
    start: (root) => ipcRenderer.invoke('desktop:start', root),
    dashboard: (root) => ipcRenderer.invoke('desktop:dashboard', root),
    chooseDirectory: () => ipcRenderer.invoke('desktop:directory'),
    captureAttachment: async (file) => {
        const path = webUtils.getPathForFile(file);
        const { name, type, size } = file;
        if (size > MAX_ATTACHMENT_BYTES) throw new Error(`${name || 'File'} exceeds the 50 MB attachment limit.`);
        const kind = type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg|heic|tiff?)$/i.test(name) ? 'image' : 'file';
        // Only a File backed by Chromium's native picker/drop/clipboard can yield a path.
        // The separate project WebContentsView does not load this trusted shell preload.
        return ipcRenderer.invoke('desktop:stage-attachment', { kind, name, ...(path ? { path } : { bytes: await file.arrayBuffer() }) });
    },
    chooseAttachments: () => ipcRenderer.invoke('desktop:attachments'),
    terminal: (kind, root, page, size) => ipcRenderer.invoke('desktop:terminal', { kind, root, page, ...size }),
    input: (id, data) => ipcRenderer.send('desktop:input', { id, data }),
    acknowledge: (id, length) => ipcRenderer.send('desktop:acknowledge', { id, length }),
    resize: (id, size) => ipcRenderer.send('desktop:resize', { id, ...size }),
    closeTerminal: (id) => ipcRenderer.invoke('desktop:close-terminal', id),
    answer: (id, promptId, answer) => ipcRenderer.invoke('desktop:answer', { id, promptId, answer }),
    onEvent: (callback) => {
        const listener = (_event, value) => callback(value);
        ipcRenderer.on('desktop:event', listener);
        return () => ipcRenderer.removeListener('desktop:event', listener);
    },
});
