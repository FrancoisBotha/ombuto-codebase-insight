// Test harness preload: the host page reports the messages it received.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('harness', { done: (messages) => ipcRenderer.send('host:done', messages) });
