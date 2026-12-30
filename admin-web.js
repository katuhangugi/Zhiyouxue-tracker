const fs = require('fs');
const os = require('os');
const path = require('path');

const appDataDir = process.env.ZYX_RUNTIME_DIR || (
  process.platform === 'win32'
    ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ZhiYouXue')
    : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'ZhiYouXue')
);
const configPath = process.env.ZYX_CONFIG_PATH || path.join(appDataDir, 'config.json');
const defaultConfigPath = path.join(__dirname, 'server', 'default-config.json');
const port = Number(process.env.ZYX_ADMIN_PORT || process.env.PORT || 3001);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`Invalid admin web port: ${port}`);
}

fs.mkdirSync(path.dirname(configPath), { recursive: true });
if (!fs.existsSync(configPath)) {
  fs.copyFileSync(defaultConfigPath, configPath);
}

process.env.ZYX_CONFIG_PATH = configPath;
process.env.ZYX_SERVER_ROLE = 'admin';
process.env.PORT = String(port);

require(path.join(__dirname, 'server', 'server.js'));

console.log(`智优学管理网站已启动: http://127.0.0.1:${port}/`);
console.log(`共享配置文件: ${configPath}`);
