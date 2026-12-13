#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

# ==============================================================================
# MiCAS — One-Command Ubuntu / Debian Native Installer (No Docker)
# Downloads all required OS & Node.js dependencies prior to app installation,
# clones from GitHub (or installs from local checkout), builds the production
# bundle, and configures systemd + Nginx + daily SQLite backups.
# ==============================================================================

DEFAULT_REPO_URL="https://github.com/testdevelmer/MiCAS.git"
REPO_URL="${SMDR_REPO_URL:-}"
REPO_BRANCH="${SMDR_BRANCH:-}"
APP_PORT="${PORT:-}"
SERVER_DOMAIN="${SMDR_DOMAIN:-}"
ENABLE_NGINX=1

APP_BASE="/opt/smdr-insight"
APP_DIR="${APP_BASE}/app"
ETC_DIR="/etc/smdr-insight"
DATA_DIR="/var/lib/smdr-insight"
LOG_DIR="/var/log/smdr-insight"

usage() {
  cat <<'EOF'
MiCAS Native Ubuntu / Debian Installer

From the MiCAS checkout:
  sudo bash scripts/install.sh

Or download the public MiCAS source from GitHub during installation:
  sudo bash install.sh --repo https://github.com/testdevelmer/MiCAS.git --branch main

Options:
  --repo <url>      GitHub repository URL to clone (HTTPS or SSH)
  --branch <name>   Git branch or tag to install (defaults to repository default branch)
  --port <port>     Internal Node.js port (existing port, or 3000 on a fresh install)
  --domain <host>   Server hostname/domain for Nginx & TLS SAN (default: auto-detected)
  --no-nginx        Skip Nginx and keep MiCAS on loopback for a separately managed proxy
  --upgrade         Rebuild from the current checkout or --repo while keeping the database and secrets
  -h, --help        Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --repo|--branch|--port|--domain)
      if [[ $# -lt 2 || -z "$2" || "$2" == -* ]]; then
        echo "ERROR: $1 requires a value." >&2
        exit 2
      fi
      case "$1" in
        --repo) REPO_URL="$2" ;;
        --branch) REPO_BRANCH="$2" ;;
        --port) APP_PORT="$2" ;;
        --domain) SERVER_DOMAIN="$2" ;;
      esac
      shift 2
      ;;
    --no-nginx)
      ENABLE_NGINX=0
      shift
      ;;
    --upgrade)
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ "${EUID}" -ne 0 ]]; then
  echo "ERROR: Please run as root (for example, prefix with 'sudo')." >&2
  exit 1
fi

if [[ ! -r /etc/os-release ]]; then
  echo "ERROR: Cannot detect operating system (/etc/os-release missing)." >&2
  exit 1
fi

# shellcheck disable=SC1091
source /etc/os-release
if ! grep -qiE "ubuntu|debian" <<< "${ID:-} ${ID_LIKE:-}"; then
  echo "ERROR: Unsupported OS (${PRETTY_NAME:-unknown}). Requires Ubuntu Server (22.04/24.04/26.04) or Debian (12/13)." >&2
  exit 1
fi

if [[ ! -d /run/systemd/system ]] || ! command -v systemctl >/dev/null 2>&1; then
  echo "ERROR: The native installer requires a running systemd instance." >&2
  exit 1
fi

if [[ -z "${APP_PORT}" && -r "${ETC_DIR}/secrets.env" ]]; then
  APP_PORT="$(sed -nE "s/^PORT[[:space:]]*=[[:space:]]*['\"]?([0-9]+)['\"]?[[:space:]]*$/\1/p" "${ETC_DIR}/secrets.env" | tail -n 1)"
fi
APP_PORT="${APP_PORT:-3000}"
if ! [[ "${APP_PORT}" =~ ^[0-9]{1,5}$ ]] || (( 10#${APP_PORT} < 1 || 10#${APP_PORT} > 65535 )); then
  echo "ERROR: Invalid port number '${APP_PORT}'." >&2
  exit 1
fi
APP_PORT=$((10#${APP_PORT}))
if [[ -n "${SERVER_DOMAIN}" && ! "${SERVER_DOMAIN}" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]]; then
  echo "ERROR: --domain must be a valid hostname." >&2
  exit 1
fi

# Detect whether the script is running inside an existing local checkout
LOCAL_SRC_DIR=""
SCRIPT_PATH="${BASH_SOURCE[0]:-}"
if [[ -n "${SCRIPT_PATH}" && -f "${SCRIPT_PATH}" ]]; then
  CANDIDATE_DIR="$(cd "$(dirname "${SCRIPT_PATH}")/.." && pwd)"
  if [[ -f "${CANDIDATE_DIR}/package.json" && -f "${CANDIDATE_DIR}/server.ts" ]]; then
    LOCAL_SRC_DIR="${CANDIDATE_DIR}"
  fi
fi
if [[ -z "${LOCAL_SRC_DIR}" && -f "${PWD}/package.json" && -f "${PWD}/server.ts" ]]; then
  LOCAL_SRC_DIR="${PWD}"
fi

# Use the configured repository only when no local checkout or explicit URL is available.
if [[ -z "${REPO_URL}" && -z "${LOCAL_SRC_DIR}" ]]; then
  REPO_URL="${DEFAULT_REPO_URL}"
fi

echo "===================================================================="
echo " MiCAS Installer"
echo " OS:           ${PRETTY_NAME:-Ubuntu/Debian} ($(dpkg --print-architecture))"
if [[ -n "${REPO_URL}" ]]; then
  echo " Source:       Git repository${REPO_BRANCH:+ (ref: ${REPO_BRANCH})}"
else
  echo " Source:       Local checkout (${LOCAL_SRC_DIR})"
fi
echo " Install Path: ${APP_DIR}"
echo " Data Path:    ${DATA_DIR}"
echo "===================================================================="

# ------------------------------------------------------------------------------
# Step 1: Download & Install All Required OS Dependencies PRIOR to App Install
# ------------------------------------------------------------------------------
echo "[1/6] Updating APT cache and installing required OS & build dependencies..."
APT_PACKAGES=(
  curl
  ca-certificates
  gnupg
  lsb-release
  git
  build-essential
  python3
  sqlite3
  libsqlite3-dev
  openssl
)
if [[ "${ENABLE_NGINX}" -eq 1 ]]; then
  APT_PACKAGES+=(nginx)
fi

apt-get update -y
apt-get install -y "${APT_PACKAGES[@]}"

# ------------------------------------------------------------------------------
# Step 2: Ensure the build and SQLite runtime have a supported Node.js version
# ------------------------------------------------------------------------------
node_runtime_ready() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 &&
    node -e '
      const [major, minor] = process.versions.node.split(".").map(Number);
      process.exit(major > 22 || (major === 22 && minor >= 12) ? 0 : 1);
    ' && npm --version >/dev/null 2>&1
}

if ! node_runtime_ready; then
  echo "[2/6] Installing Node.js 22 LTS and npm from NodeSource..."
  (
    setup_script="$(mktemp /tmp/micas-node-setup.XXXXXX)"
    trap 'rm -f -- "$setup_script"' EXIT
    curl --fail --silent --show-error --location --retry 3 \
      --output "$setup_script" https://deb.nodesource.com/setup_22.x
    bash "$setup_script"
  )
  apt-get install -y nodejs
  hash -r
else
  echo "[2/6] Node.js and npm already meet the build requirements."
fi

if ! node_runtime_ready; then
  echo "ERROR: Node.js 22.12 or newer and npm must both be available. Check the NodeSource APT output and PATH." >&2
  exit 1
fi
echo "      Using node $(node -v) and npm $(npm -v)"

# ------------------------------------------------------------------------------
# Step 3: Fetch Application Source & Prepare Dedicated System User / Paths
# ------------------------------------------------------------------------------
TMP_CLONE_DIR=""
STAGED_APP_DIR=""
cleanup() {
  if [[ -n "${TMP_CLONE_DIR}" && -d "${TMP_CLONE_DIR}" ]]; then
    rm -rf "${TMP_CLONE_DIR}"
  fi
  if [[ -n "${STAGED_APP_DIR}" ]]; then
    rm -rf "${STAGED_APP_DIR}"
  fi
}
trap cleanup EXIT

if [[ -n "${REPO_URL}" ]]; then
  echo "[3/6] Cloning MiCAS..."
  TMP_CLONE_DIR="$(mktemp -d /tmp/smdr-insight-src.XXXXXX)"
  if [[ -n "${REPO_BRANCH}" ]]; then
    git clone --depth 1 --branch "${REPO_BRANCH}" -- "${REPO_URL}" "${TMP_CLONE_DIR}"
  else
    git clone --depth 1 -- "${REPO_URL}" "${TMP_CLONE_DIR}"
  fi
  SRC_DIR="${TMP_CLONE_DIR}"
else
  echo "[3/6] Staging MiCAS from local directory ${LOCAL_SRC_DIR}..."
  SRC_DIR="${LOCAL_SRC_DIR}"
fi

if [[ ! -f "${SRC_DIR}/package.json" || ! -f "${SRC_DIR}/server.ts" ]]; then
  echo "ERROR: '${SRC_DIR}' does not appear to be a valid MiCAS repository." >&2
  exit 1
fi

if ! id -u smdr-insight >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin smdr-insight
fi

mkdir -p "${APP_BASE}" "${ETC_DIR}" "${DATA_DIR}"/{spool,imports,reports,backups,archives} "${LOG_DIR}"
STAGED_APP_DIR="$(mktemp -d "${APP_BASE}/.app-stage.XXXXXX")"
chmod 755 "${STAGED_APP_DIR}"
if [[ -e "${SRC_DIR}/.git" ]]; then
  git -c safe.directory="${SRC_DIR}" -C "${SRC_DIR}" archive HEAD |
    tar --no-same-owner -C "${STAGED_APP_DIR}" -xf -
else
  tar --exclude='node_modules' --exclude='dist' --exclude='data' --exclude='.env*' \
    -C "${SRC_DIR}" -cf - . | tar --no-same-owner -C "${STAGED_APP_DIR}" -xf -
fi

# ------------------------------------------------------------------------------
# Step 4: Install Node Application Dependencies & Build Production Bundle
# ------------------------------------------------------------------------------
echo "[4/6] Installing Node.js application dependencies and building production bundle..."
cd "${STAGED_APP_DIR}"
chmod +x scripts/*.sh

NODE_ENV=development npm ci --include=dev --no-audit --no-fund
npm run build
npm prune --omit=dev --no-audit --no-fund

cd "${APP_BASE}"
SERVICE_WAS_ACTIVE=0
if systemctl is-active --quiet smdr-insight.service 2>/dev/null; then
  SERVICE_WAS_ACTIVE=1
  systemctl stop smdr-insight.service
fi
PREVIOUS_APP_DIR="$(mktemp -d "${APP_BASE}/.app-previous.XXXXXX")"
if [[ -d "${APP_DIR}" ]]; then
  mv "${APP_DIR}" "${PREVIOUS_APP_DIR}/app"
fi
if ! mv "${STAGED_APP_DIR}" "${APP_DIR}"; then
  if [[ -d "${PREVIOUS_APP_DIR}/app" ]]; then
    mv "${PREVIOUS_APP_DIR}/app" "${APP_DIR}"
  fi
  rmdir "${PREVIOUS_APP_DIR}"
  if [[ "${SERVICE_WAS_ACTIVE}" -eq 1 ]]; then
    systemctl start smdr-insight.service
  fi
  exit 1
fi
STAGED_APP_DIR=""
cd "${APP_DIR}"

# ------------------------------------------------------------------------------
# Step 5: Configure Secrets, systemd Services & Nginx Reverse Proxy
# ------------------------------------------------------------------------------
echo "[5/6] Configuring environment secrets, systemd units, and reverse proxy..."
if [[ ! -f "${ETC_DIR}/secrets.env" ]]; then
  (
    umask 077
    cat > "${ETC_DIR}/secrets.env" <<EOF
SMDR_SESSION_SECRET=$(openssl rand -hex 32)
SMDR_BOOTSTRAP_TOKEN=$(openssl rand -hex 32)
SMDR_DATA_DIR=${DATA_DIR}
SMDR_ENABLE_SIMULATOR=false
PORT=${APP_PORT}
EOF
  )
else
  chmod 600 "${ETC_DIR}/secrets.env"
  if grep -q '^PORT=' "${ETC_DIR}/secrets.env"; then
    sed -i "s/^PORT=.*/PORT=${APP_PORT}/" "${ETC_DIR}/secrets.env"
  else
    printf '\nPORT=%s\n' "${APP_PORT}" >> "${ETC_DIR}/secrets.env"
  fi
  if ! grep -q '^SMDR_BOOTSTRAP_TOKEN=.' "${ETC_DIR}/secrets.env"; then
    printf '\nSMDR_BOOTSTRAP_TOKEN=%s\n' "$(openssl rand -hex 32)" >> "${ETC_DIR}/secrets.env"
  fi
fi

chown -R smdr-insight:smdr-insight "${DATA_DIR}" "${LOG_DIR}"
chown root:root "${APP_BASE}" "${ETC_DIR}" "${ETC_DIR}/secrets.env"

NODE_BIN="$(command -v node)"
cp packaging/systemd/smdr-insight.service /etc/systemd/system/smdr-insight.service
if [[ -n "${NODE_BIN}" && "${NODE_BIN}" != "/usr/bin/node" ]]; then
  sed -i "s|^ExecStart=/usr/bin/node |ExecStart=${NODE_BIN} |" /etc/systemd/system/smdr-insight.service
fi
cp packaging/systemd/smdr-insight-backup.service /etc/systemd/system/smdr-insight-backup.service
cp packaging/systemd/smdr-insight-backup.timer /etc/systemd/system/smdr-insight-backup.timer

if [[ "${ENABLE_NGINX}" -eq 1 ]]; then
  PRIMARY_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo '127.0.0.1')"
  CERT_CN="${SERVER_DOMAIN:-$(hostname -f 2>/dev/null || hostname)}"

  if [[ ! -f /etc/ssl/certs/smdr-insight.crt || ! -f /etc/ssl/private/smdr-insight.key ]]; then
    mkdir -p /etc/ssl/certs /etc/ssl/private
    SAN_EXT="DNS:${CERT_CN}"
    if [[ -n "${PRIMARY_IP}" && "${PRIMARY_IP}" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      SAN_EXT="${SAN_EXT},IP:${PRIMARY_IP}"
    fi
    if ! openssl req -x509 -nodes -days 825 -newkey rsa:2048 \
      -keyout /etc/ssl/private/smdr-insight.key \
      -out /etc/ssl/certs/smdr-insight.crt \
      -subj "/CN=${CERT_CN}" \
      -addext "subjectAltName=${SAN_EXT}" 2>/dev/null; then
      openssl req -x509 -nodes -days 825 -newkey rsa:2048 \
        -keyout /etc/ssl/private/smdr-insight.key \
        -out /etc/ssl/certs/smdr-insight.crt \
        -subj "/CN=${CERT_CN}"
    fi
    chmod 600 /etc/ssl/private/smdr-insight.key
  fi

  cp packaging/nginx/smdr-insight.conf /etc/nginx/sites-available/smdr-insight
  if [[ "${APP_PORT}" -ne 3000 ]]; then
    sed -i "s|http://127.0.0.1:3000|http://127.0.0.1:${APP_PORT}|g" /etc/nginx/sites-available/smdr-insight
  fi
  if [[ -n "${SERVER_DOMAIN}" ]]; then
    sed -i "s|server_name _;|server_name ${SERVER_DOMAIN};|g" /etc/nginx/sites-available/smdr-insight
  fi
  ln -sf /etc/nginx/sites-available/smdr-insight /etc/nginx/sites-enabled/smdr-insight
  rm -f /etc/nginx/sites-enabled/default
  nginx -t
  systemctl enable nginx
  systemctl restart nginx
fi

if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  if [[ "${ENABLE_NGINX}" -eq 1 ]]; then
    ufw allow 80/tcp >/dev/null || true
    ufw allow 443/tcp >/dev/null || true
  fi
fi

# ------------------------------------------------------------------------------
# Step 6: Start Services & Verify Health
# ------------------------------------------------------------------------------
echo "[6/6] Enabling and starting smdr-insight.service..."
systemctl daemon-reload
systemctl enable --now smdr-insight.service smdr-insight-backup.timer

HEALTH_OK=0
for _ in $(seq 1 20); do
  if systemctl is-active --quiet smdr-insight.service &&
    curl --fail --silent --max-time 2 "http://127.0.0.1:${APP_PORT}/api/v1/health" |
      "$NODE_BIN" -e '
        const health = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
        process.exit(health.service === "micas" && health.status === "ok" ? 0 : 1);
      ' 2>/dev/null; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

PRIMARY_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo '127.0.0.1')"
DISPLAY_HOST="${SERVER_DOMAIN:-${PRIMARY_IP}}"

echo ""
echo "===================================================================="
if [[ "${HEALTH_OK}" -eq 1 ]]; then
  echo " MiCAS is installed and running!"
  rm -rf "${PREVIOUS_APP_DIR}"
else
  echo "ERROR: MiCAS did not pass its health check. See: journalctl -u smdr-insight -n 100" >&2
  if [[ -d "${PREVIOUS_APP_DIR}/app" ]]; then
    echo " Previous application files: ${PREVIOUS_APP_DIR}/app" >&2
  fi
  exit 1
fi
if [[ "${ENABLE_NGINX}" -eq 1 ]]; then
  echo " Web UI URL:    https://${DISPLAY_HOST}"
else
  echo " Local UI URL:  http://127.0.0.1:${APP_PORT}"
fi
echo " Service logs:  sudo journalctl -u smdr-insight -f"
echo " Service status: sudo systemctl status smdr-insight"
echo " Config file:   ${ETC_DIR}/secrets.env"
echo " Data dir:      ${DATA_DIR}"
echo " First-time setup: use SMDR_BOOTSTRAP_TOKEN from the protected config file."
echo "===================================================================="
