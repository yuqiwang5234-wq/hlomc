// 打包后瘦身：删掉启动器用不到的 Vulkan 软件渲染（SwiftShader），界面只用 2D，不受影响
const fs = require('fs');
const path = require('path');
exports.default = async ctx => {
  const dir = ctx.appOutDir;
  for (const f of ['vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll', 'libvk_swiftshader.so', 'libvulkan.so.1']) {
    fs.rmSync(path.join(dir, f), { force: true });
  }
};
