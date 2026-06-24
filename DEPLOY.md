# 部署到阿里云服务器

本应用是**纯前端静态站点**（React + PWA），构建产物是一堆静态文件，传到服务器用 Nginx 托管即可。朋友各自在自己手机上填 API Key，数据只存在他们各自浏览器里。

## 前置
- 一个域名，解析（A 记录）到你的阿里云服务器公网 IP
- 阿里云安全组放行 **80 / 443** 端口；服务器防火墙同样放行
- 服务器已安装 Nginx（或用宝塔面板）

## 🚀 纯 HTTP 一步步部署（无域名，照着敲）

> 不需要域名、不需要证书。代价：不能「添加到主屏幕」装成 App，其余功能全正常。
> 注意每步是在「本地 Windows」还是「服务器」上执行。

**① 本地（项目目录）—— 构建**
```powershell
npm run build
```

**② 本地 —— 登录服务器**
```powershell
ssh root@你的服务器IP
```

**③ 服务器 —— 安装 Nginx**（Ubuntu/Debian）
```bash
sudo apt update && sudo apt install -y nginx
sudo rm -f /etc/nginx/sites-enabled/default
```
（CentOS / 阿里云 Linux：第一条换成 `sudo yum install -y nginx`，第二条不用）

**④ 服务器 —— 写站点配置**（整段一起粘贴执行）
```bash
sudo tee /etc/nginx/conf.d/rp-agent.conf > /dev/null <<'EOF'
server {
    listen 80;
    server_name _;
    root /var/www/dist;
    index index.html;
    location / { try_files $uri $uri/ /index.html; }
    location /assets/ { expires 1y; add_header Cache-Control "public, immutable"; }
    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;
}
EOF
sudo nginx -t && sudo systemctl enable nginx && sudo systemctl reload nginx
```

**⑤ 本地（另开一个 PowerShell，项目目录）—— 上传构建产物**
```powershell
scp -r dist root@你的服务器IP:/var/www/
```
（传完服务器上得到 `/var/www/dist`，正好对应 ④ 里的 root）

**⑥ 阿里云控制台 —— 放行 80 端口**
ECS → 安全组 → 入方向，加规则：端口 `80/80`、来源 `0.0.0.0/0`。
（系统防火墙：Ubuntu `sudo ufw allow 80`；CentOS `sudo firewall-cmd --permanent --add-service=http && sudo firewall-cmd --reload`）

**⑦ 访问**
浏览器打开 `http://你的服务器IP`，电脑、手机都用这个地址。

**以后更新版本**：本地 `npm run build`，再重复第 ⑤ 步覆盖即可。

---

## 1. 构建
在项目目录执行：
```bash
npm install
npm run build
```
产物输出在 `dist/`。

## 2. 上传到服务器
把 `dist/` 里的内容传到服务器的网站目录（如 `/var/www/rp-agent`）：
```bash
# Windows PowerShell / 终端自带 scp
scp -r dist/* root@你的服务器IP:/var/www/rp-agent/
```
也可用 WinSCP、FileZilla，或宝塔面板的「文件」上传。

## 3. Nginx 配置
新建 `/etc/nginx/conf.d/rp-agent.conf`：
```nginx
server {
  listen 80;
  server_name 你的域名;
  root /var/www/rp-agent;
  index index.html;

  # 单页应用回退
  location / {
    try_files $uri $uri/ /index.html;
  }

  # 带 hash 的静态资源长缓存
  location /assets/ {
    expires 1y;
    add_header Cache-Control "public, immutable";
  }

  gzip on;
  gzip_types text/css application/javascript application/json image/svg+xml;
}
```
检查并重载：
```bash
sudo nginx -t && sudo systemctl reload nginx
```

## 4. HTTPS / 证书（推荐，但非必须）

**只有 PWA 那部分依赖 HTTPS**：Service Worker、离线缓存、「添加到主屏幕」装成 App，只在 HTTPS（或 localhost）下生效。
**其余功能在纯 HTTP 下完全正常**：网页访问、对话、状态与记忆、本地数据保存、朋友填 key 调用大模型（HTTP 页面发起 HTTPS API 请求不会被拦）。

### 方案 A：没有域名 —— 直接 HTTP + 公网 IP（零证书，最省事）
用上面的 Nginx 配置，把 `server_name` 写成 `_`，监听 80；阿里云安全组放行 80。
朋友访问 `http://你的服务器IP`。代价：地址是 IP、手机浏览器地址栏显示「不安全」（仍能正常用）、不能装成 App、无离线。

### 方案 B：没有域名但想要 HTTPS（白嫖证书）
用「IP 域名」服务（无需注册域名）：假设公网 IP 是 `1.2.3.4`，直接用 `1.2.3.4.nip.io`（或 `1-2-3-4.sslip.io`）当域名——它会自动解析到你的 IP。再用 certbot 给它签证书：
```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d 1.2.3.4.nip.io
```
即可用 `https://1.2.3.4.nip.io` 访问并获得完整 PWA。
（注：nip.io / sslip.io 是公共域名，Let's Encrypt 偶有速率限制；签不下来就过一会儿再试，或换另一个后缀。）

### 方案 C：买个便宜域名（最省心、最正规）
.top / .xyz 等几元一年，解析（A 记录）到服务器 IP 后：
```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d 你的域名
```
或在阿里云申请免费 SSL 证书配置到 Nginx 443。完成后 `https://你的域名` 访问，手机即可「添加到主屏幕」。

## 5.（可选）自建代理解决 CORS
若某个大模型服务不允许浏览器直连（在「设置 → 测试连接」报 CORS / 网络错误），可在同一 Nginx 上加一个**只转发、不存 key** 的反代：
```nginx
  # 放在上面的 server { } 内
  location /llm/ {
    proxy_pass https://api.openai.com/v1/;   # 换成你要用的服务地址
    proxy_set_header Host api.openai.com;
    proxy_ssl_server_name on;
    proxy_set_header Authorization $http_authorization;  # 透传朋友前端带的 key
    add_header Access-Control-Allow-Origin "*" always;
    add_header Access-Control-Allow-Headers "*" always;
    add_header Access-Control-Allow-Methods "POST, OPTIONS" always;
    if ($request_method = OPTIONS) { return 204; }
  }
```
然后在应用「设置 → 代理」勾选「通过薄代理转发」，地址填 `https://你的域名/llm`。

## 更新版本
改完代码重新 `npm run build`，再次上传 `dist/` 覆盖即可。PWA 配置了 `autoUpdate`，用户下次打开会自动更新到新版本。

## 本地先验证生产包（可选）
```bash
npm run preview
```
会在本地起一个服务器预览 `dist/` 的生产构建效果。
