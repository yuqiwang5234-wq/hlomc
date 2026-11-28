// 启动游戏：补全文件 -> 准备 Java -> 解压 natives -> 拼接参数 -> 启动
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const config = require('./config');
const versions = require('./versions');
const java = require('./java');
const auth = require('./auth');
const rules = require('./rules');
const { allowed } = rules;

function substitute(str, vars) {
  return str.replace(/\$\{([^}]+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

function flattenArgs(list, vars, features) {
  const out = [];
  for (const a of list || []) {
    if (typeof a === 'string') { out.push(substitute(a, vars)); continue; }
    if (!allowed(a.rules, features)) continue;
    const v = Array.isArray(a.value) ? a.value : [a.value];
    v.forEach(x => out.push(substitute(x, vars)));
  }
  return out;
}

/** hlo 适配器：是否对这个版本开启了老版本兼容模式 */
function compatOf(versionId) {
  try { const j = versions.readVersionJson(versionId); return !!(j.hlomc && j.hlomc.compat); } catch { return false; }
}

async function buildCommand(versionId, account, onProgress = () => {}) {
  const compat = compatOf(versionId);
  // Windows 上远古版本用 32 位 Java 8 + 32 位原生库
  const bits32 = compat && process.platform === 'win32' && process.arch !== 'ia32';
  if (bits32) rules.setArch('ia32');
  try { return await buildCommandInner(versionId, account, onProgress, compat, bits32); }
  finally { rules.setArch(null); }
}

async function buildCommandInner(versionId, account, onProgress, compat, bits32) {
  const cfg = config.load();
  const p = config.gamePaths(cfg);
  onProgress('check');
  await versions.completeFiles(versionId, onProgress);
  const json = versions.resolveVersion(versionId);
  onProgress('java');
  const javaExe = java.toJavaw(await java.ensureJava(json, onProgress, { compat, bits32 }));

  const versionDir = path.join(p.versions, versionId);
  const nativesDir = path.join(versionDir, versionId + (bits32 ? '-natives-x86' : '-natives'));
  const libs = versions.libraryTasks(json);
  versions.extractNatives(libs.natives, nativesDir);

  const jarId = json.jar || versionId;
  const sep = process.platform === 'win32' ? ';' : ':';
  const classpath = [...new Set([...libs.classpath, path.join(p.versions, jarId, jarId + '.jar')])].join(sep);
  const s = auth.session(account);
  const assetsIndex = json.assetIndex ? json.assetIndex.id : json.assets;
  const assetsRoot = assetsIndex === 'legacy' || assetsIndex === 'pre-1.6' ? path.join(p.assets, 'virtual', assetsIndex) : p.assets;

  const vars = {
    auth_player_name: s.name,
    version_name: versionId,
    game_directory: versions.gameDirFor(versionId),
    assets_root: assetsRoot,
    game_assets: assetsRoot,
    assets_index_name: assetsIndex,
    auth_uuid: s.uuid,
    auth_access_token: s.accessToken,
    auth_session: s.accessToken,
    clientid: s.clientId,
    auth_xuid: s.xuid,
    user_type: s.userType,
    user_properties: '{}',
    version_type: 'hlomc ' + require('../../package.json').version,
    natives_directory: nativesDir,
    launcher_name: 'hlomc',
    launcher_version: '0.99.0',
    classpath,
    classpath_separator: sep,
    library_directory: p.libraries,
    resolution_width: String(cfg.windowWidth),
    resolution_height: String(cfg.windowHeight),
    quickPlayPath: '', quickPlaySingleplayer: '', quickPlayMultiplayer: '', quickPlayRealms: ''
  };
  const features = { has_custom_resolution: true, is_demo_user: false };

  // 32 位 JVM 最多只能稳定分配约 1 GB 堆内存
  const maxMem = bits32 ? Math.min(cfg.maxMemoryMB, 1024) : cfg.maxMemoryMB;
  const minMem = Math.min(cfg.minMemoryMB || 256, maxMem);
  const jvm = [
    `-Xmx${maxMem}m`, `-Xms${minMem}m`,
    ...(compat ? [] : ['-XX:+UseG1GC', '-XX:-UseAdaptiveSizePolicy']), '-XX:-OmitStackTraceInFastThrow',
    ...(compat ? COMPAT_FLAGS(versions.gameDirFor(versionId)) : []),
    '-Dlog4j2.formatMsgNoLookups=true',
    '-Dfile.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8',
    '-Dminecraft.launcher.brand=hlomc', '-Dminecraft.launcher.version=0.99.0'
  ];
  if (cfg.jvmArgs) jvm.push(...cfg.jvmArgs.split(/\s+/).filter(Boolean));
  if (json.logging && json.logging.client) {
    const f = json.logging.client.file;
    const lf = path.join(p.assets, 'log_configs', f.id);
    if (fs.existsSync(lf)) jvm.push(json.logging.client.argument.replace('${path}', lf));
  }
  if (json.arguments && json.arguments.jvm) {
    // Forge/NeoForge 1.17+：ignoreList 里写的是 ${version_name}.jar，但实际 classpath 上的是原版 jar（如 1.20.1.jar），
    // 不加进去会导致 “Module minecraft contains package ...” 模块冲突，游戏直接退出。
    jvm.push(...flattenArgs(json.arguments.jvm, vars, features).map(a =>
      a.startsWith('-DignoreList=') && !a.split(',').includes(jarId + '.jar') ? a + ',' + jarId + '.jar' : a));
  } else {
    if (process.platform === 'win32') jvm.push('-XX:HeapDumpPath=MojangTricksIntelDriversForPerformance_javaw.exe_minecraft.exe.heapdump');
    jvm.push(`-Djava.library.path=${nativesDir}`, '-cp', classpath);
  }

  let game;
  if (json.arguments && json.arguments.game) game = flattenArgs(json.arguments.game, vars, features);
  else game = substitute(json.minecraftArguments || '', vars).split(/\s+/).filter(Boolean);
  if (!game.includes('--width')) game.push('--width', vars.resolution_width, '--height', vars.resolution_height);
  // 去掉值为空的 quickPlay 参数
  for (let i = game.length - 1; i >= 0; i--) if (/^--quickPlay/.test(game[i]) && (game[i + 1] === '' || game[i + 1] === undefined)) game.splice(i, 2);

  return { java: javaExe, args: [...jvm, json.mainClass, ...game], cwd: vars.game_directory };
}

// hlo 适配器的老版本兼容参数
const COMPAT_FLAGS = gameDir => [
  '-Djava.util.Arrays.useLegacyMergeSort=true',          // 修复老版本 “Comparison method violates its general contract” 崩溃
  '-Dsun.java2d.d3d=false', '-Dsun.java2d.noddraw=true', // 老 AWT/Applet 窗口在新显卡驱动下黑屏
  '-Dorg.lwjgl.opengl.Display.allowSoftwareOpenGL=true', // 没有硬件 OpenGL 时回落软件渲染
  '-Djava.net.preferIPv4Stack=true',
  '-Dfml.ignoreInvalidMinecraftCertificates=true', '-Dfml.ignorePatchDiscrepancies=true', // 老 Forge 证书校验
  '-Dminecraft.applet.TargetDirectory=' + gameDir,       // 远古版本（Applet）的存档目录
  '-Dhttp.agent=Mozilla/5.0'
];

async function launch(versionId, account, onProgress = () => {}, onLog = () => {}) {
  const cmd = await buildCommand(versionId, account, onProgress);
  onProgress('launching');
  fs.mkdirSync(cmd.cwd, { recursive: true });
  const child = spawn(cmd.java, cmd.args, { cwd: cmd.cwd, detached: false, windowsHide: false });
  child.stdout.on('data', d => onLog(String(d)));
  child.stderr.on('data', d => onLog(String(d)));
  return child;
}

/** 简单的崩溃分析：根据日志关键字给出原因（返回 i18n 键） */
function analyzeCrash(log, gameRoot = '') {
  const r = [];
  if (/Failed to load a library|Can't load IA 32-bit|Can't load AMD 64-bit|UnsatisfiedLinkError|lwjgl\.dll|liblwjgl/i.test(log)) r.push('crash.natives');
  if (/UnsupportedClassVersionError|has been compiled by a more recent version of the Java Runtime|requires Java \d+|Unsupported class file major version/i.test(log)) r.push('crash.java');
  if (/OutOfMemoryError|Could not reserve enough space|Unable to allocate|There is insufficient memory/i.test(log)) r.push('crash.memory');
  if (/GLFW error 65542|GLFW error 65543|WGL: The driver does not appear to support OpenGL|Pixel format not accelerated|OpenGL 3\.2 .*not supported/i.test(log)) r.push('crash.opengl');
  if (/ResolutionException|Module .* contains package|reads more than one module named/i.test(log)) r.push('crash.module');
  if (/Missing or unsupported mandatory dependencies|Incompatible mods? found|ModResolutionException|requires .* of .*, which is missing|Mod .* requires/i.test(log)) r.push('crash.mods');
  if (/[^\x00-\x7f]/.test(gameRoot) && (r.length === 0 || r.includes('crash.natives'))) r.push('crash.path');
  return r;
}

module.exports = { buildCommand, launch, analyzeCrash, compatOf };
