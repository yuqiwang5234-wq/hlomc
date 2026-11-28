// 离线账号（免费）：UUID 与官方服务器离线模式算法一致  UUID.nameUUIDFromBytes("OfflinePlayer:" + name)
const crypto = require('crypto');

function offlineUUID(name) {
  const md5 = crypto.createHash('md5').update('OfflinePlayer:' + name, 'utf8').digest();
  md5[6] = (md5[6] & 0x0f) | 0x30; // version 3
  md5[8] = (md5[8] & 0x3f) | 0x80; // IETF variant
  const h = md5.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** 返回 null 表示合法，否则返回错误 key（用于多语言提示） */
function validateName(name) {
  if (!name || !name.trim()) return 'err.nameEmpty';
  if (name.length < 3 || name.length > 16) return 'err.nameLength';
  if (!/^[A-Za-z0-9_]+$/.test(name)) return 'err.nameChars';
  return null;
}

function createOffline(name) {
  return { type: 'offline', name, uuid: offlineUUID(name) };
}

function session(account) {
  return {
    name: account.name,
    uuid: account.uuid.replace(/-/g, ''),
    accessToken: crypto.randomBytes(16).toString('hex'),
    userType: 'legacy',
    xuid: '0',
    clientId: '0'
  };
}

module.exports = { offlineUUID, validateName, createOffline, session };
