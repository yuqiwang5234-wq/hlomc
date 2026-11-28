// 安全桥接：渲染进程只能调用这里暴露的接口
const { contextBridge, ipcRenderer } = require('electron');

const call = async (ch, ...args) => {
  const r = await ipcRenderer.invoke(ch, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
};

contextBridge.exposeInMainWorld('hlomc', {
  call,
  on: (ch, fn) => ipcRenderer.on(ch, (_e, d) => fn(d)),
  minimize: () => ipcRenderer.send('win:min'),
  close: () => ipcRenderer.send('win:close'),
  openUrl: url => ipcRenderer.send('open:url', url)
});
