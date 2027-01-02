#!/usr/bin/env bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH}"

# ==============================================================================
# MiCAS — One-Command Ubuntu / Debian Native Installer (No Docker)
#
# Quick install (Ubuntu 22.04/24.04/26.04 or Debian 12/13):
#   curl -fsSL https://raw.githubusercontent.com/testdevelmer/MiCAS/main/scripts/install.sh | sudo bash
#
# Wrapped in main() so bash reads the entire script before executing when piped.
# ==============================================================================

TMP_CLONE_DIR=""
STAGED_APP_DIR=""

cleanup() {
  if [[ -n "${TMP_CLONE_DIR}" && -d "${TMP_CLONE_DIR}" ]]; then
    rm -rf "${TMP_CLONE_DIR}"
  fi
  if [[ -n "${STAGED_APP_DIR}" && -d "${STAGED_APP_DIR}" ]]; then
    rm -rf "${STAGED_APP_DIR}"
  fi
}
trap cleanup EXIT

usage() {
  cat <<'EOF'
MiCAS Native Ubuntu / Debian Installer

One-command install or upgrade from GitHub:
  curl -fsSL https://raw.githubusercontent.com/testdevelmer/MiCAS/main/scripts/install.sh | sudo bash

With options (pass arguments after `--`):
  curl -fsSL https://raw.githubusercontent.com/testdevelmer/MiCAS/main/scripts/install.sh | sudo bash -s -- --domain micas.example.com

From an existing MiCAS checkout:
  sudo bash scripts/install.sh

Options:
  --repo <url>             GitHub repository URL to clone (HTTPS or SSH)
  --branch <name>          Git branch or tag to install (defaults to main for the official repo)
  --ref <tag-or-sha>       Pin installation to an exact Git tag or commit SHA
  --port <port>            Internal Node.js port (existing port, or 3000 on a fresh install)
  --domain <host>          Server hostname/domain for Nginx & TLS SAN (default: auto-detected)
  --allow-cidr <cidr>      Restrict Nginx access to a trusted CIDR (repeatable)
  --allow-unlocked-install Permit npm install fallback if package-lock.json is out of sync
  --no-nginx               Skip Nginx and keep MiCAS on loopback for a separately managed proxy
  --local                  Force installing from the current checkout directory
  --upgrade                Require an existing MiCAS installation and secrets file
  -h, --help               Show this help message
EOF
}

node_runtime_ready() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 &&
    node -e '
      const [major] = process.versions.node.split(".").map(Number);
      process.exit(major >= 26 ? 0 : 1);
    ' && npm --version >/dev/null 2>&1
}

# Older installations may already have a secrets file without a setup token.
ensure_bootstrap_token() {
  local file="$1" token
  if grep -Eq "^SMDR_BOOTSTRAP_TOKEN=.*[^[:space:]\"']" "$file"; then
    return 0
  fi
  token="$(openssl rand -hex 24)" || return 1
  [[ -n "$token" ]] || return 1
  sed -i '/^SMDR_BOOTSTRAP_TOKEN=/d' "$file"
  printf '\nSMDR_BOOTSTRAP_TOKEN=%s\n' "$token" >> "$file"
  GENERATED_BOOTSTRAP_TOKEN=1
}

# Set secure defaults for new and upgraded timer installations. Never rotate a
# configured key on upgrade, or earlier snapshots would need a different key.
ensure_backup_encryption() {
  local file="$1" key
  if grep -Eq "^SMDR_BACKUP_ENCRYPT=[\"']?false[\"']?[[:space:]]*$" "$file"; then
    return 0
  fi
  if ! grep -Eq "^SMDR_BACKUP_PASSPHRASE=.*[^[:space:]\"']" "$file"; then
    key="$(openssl rand -hex 32)" || return 1
    [[ "${#key}" -eq 64 ]] || return 1
    sed -i '/^SMDR_BACKUP_PASSPHRASE=/d' "$file"
    printf '\nSMDR_BACKUP_PASSPHRASE=%s\n' "$key" >> "$file"
  fi
  if ! grep -Eq "^SMDR_BACKUP_ENCRYPT=[\"']?true[\"']?[[:space:]]*$" "$file"; then
    sed -i '/^SMDR_BACKUP_ENCRYPT=/d' "$file"
    printf '\nSMDR_BACKUP_ENCRYPT=true\n' >> "$file"
  fi
}

main() {
  umask 022

  local DEFAULT_REPO_URL="https://github.com/testdevelmer/MiCAS.git"
  local DEFAULT_REPO_BRANCH="main"
  local REPO_URL="${SMDR_REPO_URL:-}"
  local REPO_BRANCH="${SMDR_BRANCH:-}"
  local REPO_REF="${SMDR_REF:-}"
  local APP_PORT="${PORT:-}"
  local SERVER_DOMAIN="${SMDR_DOMAIN:-}"
  local ALLOW_CIDRS=()
  local ALLOW_UNLOCKED_INSTALL=0
  local ENABLE_NGINX=1
  local FORCE_LOCAL=0
  local UPGRADE_ONLY=0

  local APP_BASE="/opt/smdr-insight"
  local APP_DIR="${APP_BASE}/app"
  local ETC_DIR="/etc/smdr-insight"
  local DATA_DIR="/var/lib/smdr-insight"
  local LOG_DIR="/var/log/smdr-insight"

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --repo|--branch|--ref|--port|--domain|--allow-cidr)
        if [[ $# -lt 2 || -z "$2" || "$2" == -* ]]; then
          echo "ERROR: $1 requires a value." >&2
          exit 2
        fi
        case "$1" in
          --repo) REPO_URL="$2" ;;
          --branch) REPO_BRANCH="$2" ;;
          --ref) REPO_REF="$2" ;;
          --port) APP_PORT="$2" ;;
          --domain) SERVER_DOMAIN="$2" ;;
          --allow-cidr) ALLOW_CIDRS+=("$2") ;;
        esac
        shift 2
        ;;
      --allow-unlocked-install)
        ALLOW_UNLOCKED_INSTALL=1
        shift
        ;;
      --no-nginx)
        ENABLE_NGINX=0
        shift
        ;;
      --local)
        FORCE_LOCAL=1
        shift
        ;;
      --upgrade)
        UPGRADE_ONLY=1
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
    echo "ERROR: Please run as root (for example, pipe to 'sudo bash')." >&2
    exit 1
  fi

  if [[ "${UPGRADE_ONLY}" -eq 1 && ( ! -f "${APP_DIR}/package.json" || ! -s "${ETC_DIR}/secrets.env" ) ]]; then
    echo "ERROR: --upgrade requires an installed application and existing secrets.env. Omit --upgrade for a fresh installation." >&2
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
  if [[ -n "${REPO_REF}" && ! "${REPO_REF}" =~ ^[a-zA-Z0-9._/-]+$ ]]; then
    echo "ERROR: --ref contains invalid characters." >&2
    exit 1
  fi
  for cidr in "${ALLOW_CIDRS[@]}"; do
    if ! [[ "${cidr}" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}(/[0-9]{1,2})?$ || "${cidr}" =~ ^[0-9a-fA-F:]+(/[0-9]{1,3})?$ ]]; then
      echo "ERROR: Invalid CIDR or IP '${cidr}' passed to --allow-cidr." >&2
      exit 1
    fi
  done

  # Detect whether executed from a local checkout file vs piped via curl | sudo bash
  local LOCAL_SRC_DIR=""
  local SCRIPT_PATH="${BASH_SOURCE[0]:-}"
  if [[ "${FORCE_LOCAL}" -eq 1 ]]; then
    if [[ -f "${PWD}/package.json" && -f "${PWD}/server.ts" ]]; then
      LOCAL_SRC_DIR="${PWD}"
    else
      echo "ERROR: --local specified, but '${PWD}' is not a MiCAS repository." >&2
      exit 1
    fi
  elif [[ -n "${SCRIPT_PATH}" && -f "${SCRIPT_PATH}" ]]; then
    local CANDIDATE_DIR
    CANDIDATE_DIR="$(cd "$(dirname "${SCRIPT_PATH}")/.." && pwd)"
    if [[ -f "${CANDIDATE_DIR}/package.json" && -f "${CANDIDATE_DIR}/server.ts" ]]; then
      LOCAL_SRC_DIR="${CANDIDATE_DIR}"
    elif [[ -f "${PWD}/package.json" && -f "${PWD}/server.ts" ]]; then
      LOCAL_SRC_DIR="${PWD}"
    fi
  fi

  # Default to downloading the official GitHub repo when piped or outside a checkout
  if [[ -z "${REPO_URL}" && -z "${LOCAL_SRC_DIR}" ]]; then
    REPO_URL="${DEFAULT_REPO_URL}"
    if [[ -z "${REPO_BRANCH}" ]]; then
      REPO_BRANCH="${DEFAULT_REPO_BRANCH}"
    fi
  fi

  echo "===================================================================="
  echo " MiCAS Installer"
  echo " OS:           ${PRETTY_NAME:-Ubuntu/Debian} ($(dpkg --print-architecture))"
  if [[ -n "${REPO_URL}" ]]; then
    echo " Source:       ${REPO_URL}${REPO_BRANCH:+ (branch: ${REPO_BRANCH})}"
  else
    echo " Source:       Local checkout (${LOCAL_SRC_DIR})"
  fi
  echo " Install Path: ${APP_DIR}"
  echo " Data Path:    ${DATA_DIR}"
  echo "===================================================================="

  # ----------------------------------------------------------------------------
  # Step 1: Download & Install All Required OS Dependencies PRIOR to App Install
  # ----------------------------------------------------------------------------
  echo "[1/6] Updating APT cache and installing required OS & build dependencies..."
  local APT_PACKAGES=(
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

  apt-get update -y </dev/null
  apt-get install -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "${APT_PACKAGES[@]}" </dev/null

  # ----------------------------------------------------------------------------
  # Step 2: Ensure the build and SQLite runtime have a supported Node.js version
  # ----------------------------------------------------------------------------
  if ! node_runtime_ready; then
    echo "[2/6] Installing Node.js 26 LTS and npm from NodeSource..."
    (
      setup_script="$(mktemp /tmp/micas-node-setup.XXXXXX)"
      trap 'rm -f -- "$setup_script"' EXIT
      curl --fail --silent --show-error --location --retry 3 \
        --output "$setup_script" https://deb.nodesource.com/setup_26.x </dev/null
      bash "$setup_script" </dev/null
    )
    apt-get install -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold nodejs </dev/null
    hash -r
  else
    echo "[2/6] Node.js and npm already meet the build requirements."
  fi

  if ! node_runtime_ready; then
    echo "ERROR: Node.js 26 LTS or newer and npm must both be available. Check the NodeSource APT output and PATH." >&2
    exit 1
  fi
  echo "      Using node $(node -v) and npm $(npm -v)"

  # ----------------------------------------------------------------------------
  # Step 3: Fetch Application Source & Prepare Dedicated System User / Paths
  # ----------------------------------------------------------------------------
  local SRC_DIR=""
  local DEPLOYED_SHA=""
  if [[ -n "${REPO_URL}" ]]; then
    echo "[3/6] Cloning MiCAS from ${REPO_URL}..."
    TMP_CLONE_DIR="$(mktemp -d /tmp/smdr-insight-src.XXXXXX)"
    if [[ -n "${REPO_REF}" ]]; then
      git clone --no-checkout -- "${REPO_URL}" "${TMP_CLONE_DIR}" </dev/null
      git -c safe.directory="${TMP_CLONE_DIR}" -C "${TMP_CLONE_DIR}" checkout --detach "${REPO_REF}" </dev/null
    elif [[ -n "${REPO_BRANCH}" ]]; then
      git clone --depth 1 --branch "${REPO_BRANCH}" -- "${REPO_URL}" "${TMP_CLONE_DIR}" </dev/null
    else
      git clone --depth 1 -- "${REPO_URL}" "${TMP_CLONE_DIR}" </dev/null
    fi
    SRC_DIR="${TMP_CLONE_DIR}"
  else
    echo "[3/6] Staging MiCAS from local directory ${LOCAL_SRC_DIR}..."
    SRC_DIR="${LOCAL_SRC_DIR}"
  fi
  if [[ -e "${SRC_DIR}/.git" ]]; then
    DEPLOYED_SHA="$(git -c safe.directory="${SRC_DIR}" -C "${SRC_DIR}" rev-parse HEAD 2>/dev/null || true)"
  fi

  if [[ ! -f "${SRC_DIR}/package.json" || ! -f "${SRC_DIR}/server.ts" ]]; then
    echo "ERROR: '${SRC_DIR}' does not appear to be a valid MiCAS repository." >&2
    exit 1
  fi

  if ! id -u smdr-insight >/dev/null 2>&1; then
    useradd --system --no-create-home --shell /usr/sbin/nologin smdr-insight
  fi

  mkdir -p "${APP_BASE}" "${ETC_DIR}" "${DATA_DIR}"/{spool,imports,reports,backups,archives} "${LOG_DIR}"
  chmod 755 "${APP_BASE}" "${ETC_DIR}"
  STAGED_APP_DIR="$(mktemp -d "${APP_BASE}/.app-stage.XXXXXX")"
  chmod 755 "${STAGED_APP_DIR}"
  if [[ -e "${SRC_DIR}/.git" ]]; then
    git -c safe.directory="${SRC_DIR}" -C "${SRC_DIR}" archive HEAD |
      tar --exclude='tests' --exclude='docs/internal' --no-same-owner -C "${STAGED_APP_DIR}" -xf -
  else
    tar --exclude='./docs/internal' --exclude='node_modules' --exclude='dist' --exclude='data' --exclude='.env*' \
      -C "${SRC_DIR}" -cf - . | tar --exclude='tests' --no-same-owner -C "${STAGED_APP_DIR}" -xf -
  fi

  # ----------------------------------------------------------------------------
  # Step 4: Install Node Application Dependencies & Build Production Bundle
  # ----------------------------------------------------------------------------
  echo "[4/6] Installing Node.js application dependencies and building production bundle..."
  cd "${STAGED_APP_DIR}"
  chmod +x scripts/*.sh

  if [[ -n "${DEPLOYED_SHA}" ]]; then
    printf '%s\n' "${DEPLOYED_SHA}" > "${STAGED_APP_DIR}/RELEASE_SHA"
  fi
  if [[ -f package-lock.json ]]; then
    if ! NODE_ENV=development npm ci --include=dev --no-audit --no-fund </dev/null; then
      if [[ "${ALLOW_UNLOCKED_INSTALL}" -eq 1 ]]; then
        echo "WARNING: npm ci failed; --allow-unlocked-install set, falling back to npm install..." >&2
        NODE_ENV=development npm install --include=dev --no-audit --no-fund </dev/null
      else
        echo "ERROR: npm ci failed (package-lock.json may be out of sync with package.json). Aborting for reproducible install; pass --allow-unlocked-install to override." >&2
        exit 1
      fi
    fi
  elif [[ "${ALLOW_UNLOCKED_INSTALL}" -eq 1 ]]; then
    NODE_ENV=development npm install --include=dev --no-audit --no-fund </dev/null
  else
    echo "ERROR: package-lock.json is missing. Aborting for reproducible install; pass --allow-unlocked-install to override." >&2
    exit 1
  fi
  npm run build </dev/null
  npm prune --omit=dev --no-audit --no-fund </dev/null
  chown -R root:root "${STAGED_APP_DIR}"
  chmod -R a+rX "${STAGED_APP_DIR}"

  cd "${APP_BASE}"
  local SERVICE_WAS_ACTIVE=0
  if systemctl is-active --quiet smdr-insight.service 2>/dev/null; then
    SERVICE_WAS_ACTIVE=1
    systemctl stop smdr-insight.service </dev/null
  fi
  local PREVIOUS_APP_DIR
  PREVIOUS_APP_DIR="$(mktemp -d "${APP_BASE}/.app-previous.XXXXXX")"
  if [[ -d "${APP_DIR}" ]]; then
    mv "${APP_DIR}" "${PREVIOUS_APP_DIR}/app"
  fi
  if ! mv "${STAGED_APP_DIR}" "${APP_DIR}"; then
    if [[ -d "${PREVIOUS_APP_DIR}/app" ]]; then
      mv "${PREVIOUS_APP_DIR}/app" "${APP_DIR}"
    fi
    rmdir "${PREVIOUS_APP_DIR}" 2>/dev/null || true
    if [[ "${SERVICE_WAS_ACTIVE}" -eq 1 ]]; then
      systemctl start smdr-insight.service </dev/null || true
    fi
    exit 1
  fi
  STAGED_APP_DIR=""
  cd "${APP_DIR}"

  # ----------------------------------------------------------------------------
  # Step 5: Configure Secrets, systemd Services & Nginx Reverse Proxy
  # ----------------------------------------------------------------------------
  echo "[5/6] Configuring environment secrets, systemd units, and reverse proxy..."
  local GENERATED_BOOTSTRAP_TOKEN=0
  if [[ ! -f "${ETC_DIR}/secrets.env" ]]; then
    GENERATED_BOOTSTRAP_TOKEN=1
    (
      umask 077
      cat > "${ETC_DIR}/secrets.env" <<EOF
SMDR_SESSION_SECRET=$(openssl rand -hex 32)
SMDR_SECRETS_KEY=$(openssl rand -hex 32)
SMDR_BOOTSTRAP_TOKEN=$(openssl rand -hex 24)
SMDR_DATA_DIR=${DATA_DIR}
SMDR_ENABLE_SIMULATOR=false
PORT=${APP_PORT}
EOF
    )
  else
    chmod 600 "${ETC_DIR}/secrets.env"
    ensure_bootstrap_token "${ETC_DIR}/secrets.env"
    if grep -q '^PORT=' "${ETC_DIR}/secrets.env"; then
      sed -i "s/^PORT=.*/PORT=${APP_PORT}/" "${ETC_DIR}/secrets.env"
    else
      printf '\nPORT=%s\n' "${APP_PORT}" >> "${ETC_DIR}/secrets.env"
    fi
    if ! grep -q '^SMDR_SESSION_SECRET=.\{16,\}' "${ETC_DIR}/secrets.env"; then
      sed -i '/^SMDR_SESSION_SECRET=/d' "${ETC_DIR}/secrets.env"
      printf '\nSMDR_SESSION_SECRET=%s\n' "$(openssl rand -hex 32)" >> "${ETC_DIR}/secrets.env"
    fi
    if ! grep -q '^SMDR_SECRETS_KEY=.\{16,\}' "${ETC_DIR}/secrets.env"; then
      sed -i '/^SMDR_SECRETS_KEY=/d' "${ETC_DIR}/secrets.env"
      printf '\nSMDR_SECRETS_KEY=%s\n' "$(openssl rand -hex 32)" >> "${ETC_DIR}/secrets.env"
    fi
  fi

  ensure_backup_encryption "${ETC_DIR}/secrets.env"
  chown -R smdr-insight:smdr-insight "${DATA_DIR}" "${LOG_DIR}"
  chown root:root "${APP_BASE}" "${ETC_DIR}" "${ETC_DIR}/secrets.env"

  local NODE_BIN
  NODE_BIN="$(command -v node)"
  cp packaging/systemd/smdr-insight.service /etc/systemd/system/smdr-insight.service
  if [[ -n "${NODE_BIN}" && "${NODE_BIN}" != "/usr/bin/node" ]]; then
    sed -i "s|^ExecStart=/usr/bin/node |ExecStart=${NODE_BIN} |" /etc/systemd/system/smdr-insight.service
  fi
  cp packaging/systemd/smdr-insight-backup.service /etc/systemd/system/smdr-insight-backup.service
  cp packaging/systemd/smdr-insight-backup.timer /etc/systemd/system/smdr-insight-backup.timer

  if [[ "${ENABLE_NGINX}" -eq 1 ]]; then
    local PRIMARY_IP CERT_CN SAN_EXT
    PRIMARY_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo '127.0.0.1')"
    CERT_CN="${SERVER_DOMAIN:-$(hostname -f 2>/dev/null || hostname)}"
    if ! [[ "${CERT_CN}" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]]; then
      CERT_CN="localhost"
    fi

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
        -addext "subjectAltName=${SAN_EXT}" </dev/null 2>/dev/null; then
        openssl req -x509 -nodes -days 825 -newkey rsa:2048 \
          -keyout /etc/ssl/private/smdr-insight.key \
          -out /etc/ssl/certs/smdr-insight.crt \
          -subj "/CN=${CERT_CN}" </dev/null
      fi
      chmod 600 /etc/ssl/private/smdr-insight.key
      echo "WARNING: Generated a self-signed TLS certificate for ${CERT_CN}. Replace /etc/ssl/certs/smdr-insight.crt and /etc/ssl/private/smdr-insight.key with a trusted CA certificate for production." >&2
    fi

    local NGINX_CONFIG
    NGINX_CONFIG="$(bash packaging/nginx/render.sh)"
    printf '%s\n' "${NGINX_CONFIG}" > /etc/nginx/sites-available/smdr-insight
    if [[ "${APP_PORT}" -ne 3000 ]]; then
      sed -i "s|http://127.0.0.1:3000|http://127.0.0.1:${APP_PORT}|g" /etc/nginx/sites-available/smdr-insight
    fi
    if [[ -n "${SERVER_DOMAIN}" ]]; then
      sed -i "s|server_name _;|server_name ${SERVER_DOMAIN};|g" /etc/nginx/sites-available/smdr-insight
    fi
    if [[ "${#ALLOW_CIDRS[@]}" -gt 0 ]]; then
      mkdir -p /etc/nginx/snippets
      {
        echo "# Generated by scripts/install.sh --allow-cidr"
        for cidr in "${ALLOW_CIDRS[@]}"; do
          echo "allow ${cidr};"
        done
        echo "deny all;"
      } > /etc/nginx/snippets/micas-allowlist.conf
      sed -i 's|# include /etc/nginx/snippets/micas-allowlist.conf;|include /etc/nginx/snippets/micas-allowlist.conf;|' /etc/nginx/sites-available/smdr-insight
    fi
    ln -sf /etc/nginx/sites-available/smdr-insight /etc/nginx/sites-enabled/smdr-insight
    rm -f /etc/nginx/sites-enabled/default
    nginx -t </dev/null
    systemctl enable nginx </dev/null
    systemctl restart nginx </dev/null
  fi

  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    if [[ "${ENABLE_NGINX}" -eq 1 ]]; then
      ufw allow 80/tcp >/dev/null </dev/null || true
      ufw allow 443/tcp >/dev/null </dev/null || true
    fi
  fi

  # ----------------------------------------------------------------------------
  # Step 6: Start Services & Verify Health
  # ----------------------------------------------------------------------------
  echo "[6/6] Enabling and starting smdr-insight.service..."
  systemctl daemon-reload </dev/null
  if ! systemctl enable --now smdr-insight.service smdr-insight-backup.timer </dev/null; then
    echo "ERROR: Failed to start smdr-insight.service. Check logs: journalctl -u smdr-insight -n 100" >&2
    exit 1
  fi

  local HEALTH_OK=0
  for _ in $(seq 1 20); do
    if systemctl is-active --quiet smdr-insight.service &&
      curl --fail --silent --max-time 2 "http://127.0.0.1:${APP_PORT}/api/v1/health" </dev/null |
        "$NODE_BIN" -e '
          const health = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
          process.exit(health.service === "micas" && health.status === "ok" ? 0 : 1);
        ' 2>/dev/null; then
      HEALTH_OK=1
      break
    fi
    sleep 1
  done

  local PRIMARY_IP DISPLAY_HOST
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
    echo " Web UI URL:      https://${DISPLAY_HOST}"
  else
    echo " Local UI URL:    http://127.0.0.1:${APP_PORT}"
  fi
  echo " Service logs:    sudo journalctl -u smdr-insight -f"
  echo " Service status:  sudo systemctl status smdr-insight"
  echo " Config file:     ${ETC_DIR}/secrets.env"
  echo " Data dir:        ${DATA_DIR}"
  if [[ -n "${DEPLOYED_SHA}" ]]; then
    echo " Release SHA:     ${DEPLOYED_SHA}"
  fi
  echo " First-time setup: open the URL above to claim your Super Administrator account."
  if [[ "${GENERATED_BOOTSTRAP_TOKEN}" -eq 1 ]]; then
    echo " Setup token cmd: sudo grep '^SMDR_BOOTSTRAP_TOKEN=' ${ETC_DIR}/secrets.env"
  fi
  echo " Recovery:        store a protected copy of ${ETC_DIR}/secrets.env off-host, separate from backup files."
  echo "===================================================================="
}

main "$@"
