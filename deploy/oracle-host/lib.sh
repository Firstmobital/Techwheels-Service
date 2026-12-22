# shellcheck shell=bash
# Sourced by the Oracle host helpers. Holds no secrets: everything comes from
# the environment or from deploy/oracle-host/.local/oci.env (git-ignored).
#
# Required (see RUNBOOK.md, "Credentials"):
#   OCI_CLI_USER, OCI_CLI_TENANCY, OCI_CLI_FINGERPRINT, OCI_CLI_REGION
#   OCI_CLI_KEY_CONTENT (PEM text) or OCI_CLI_KEY_FILE (path to the PEM)
#   TW_OCI_NAMESPACE, TW_OCI_COMPARTMENT, TW_OCI_INSTANCE
#   TW_OCI_RC_PAR   write-only pre-authenticated request URL for command output
# Optional: TW_OCI_BUCKET (default tw-ai-os-deploy), OCI_BIN (default: oci on PATH)
set -euo pipefail
TW_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
[ -f "$TW_DIR/.local/oci.env" ] && { set -a; . "$TW_DIR/.local/oci.env"; set +a; }

for v in OCI_CLI_USER OCI_CLI_TENANCY OCI_CLI_FINGERPRINT OCI_CLI_REGION TW_OCI_NAMESPACE TW_OCI_COMPARTMENT TW_OCI_INSTANCE; do
  [ -n "${!v:-}" ] || { echo "missing $v (see deploy/oracle-host/RUNBOOK.md)" >&2; exit 2; }
done
TW_OCI_BUCKET=${TW_OCI_BUCKET:-tw-ai-os-deploy}
OCI_BIN=${OCI_BIN:-oci}

# A private config file for this shell only (mode 600, removed on exit).
TW_TMP=$(mktemp -d); chmod 700 "$TW_TMP"; trap 'rm -rf "$TW_TMP"' EXIT
if [ -n "${OCI_CLI_KEY_CONTENT:-}" ]; then
  (umask 077; printf '%s\n' "$OCI_CLI_KEY_CONTENT" > "$TW_TMP/key.pem"); TW_KEY="$TW_TMP/key.pem"
elif [ -n "${OCI_CLI_KEY_FILE:-}" ]; then TW_KEY=$OCI_CLI_KEY_FILE
else echo "missing OCI_CLI_KEY_CONTENT or OCI_CLI_KEY_FILE" >&2; exit 2; fi
(umask 077; printf '[DEFAULT]\nuser=%s\nfingerprint=%s\ntenancy=%s\nregion=%s\nkey_file=%s\n' \
  "$OCI_CLI_USER" "$OCI_CLI_FINGERPRINT" "$OCI_CLI_TENANCY" "$OCI_CLI_REGION" "$TW_KEY" > "$TW_TMP/config")
export OCI_CLI_CONFIG_FILE="$TW_TMP/config" OCI_CLI_SUPPRESS_FILE_PERMISSIONS_WARNING=True SUPPRESS_LABEL_WARNING=True
[ -f /root/.ccr/ca-bundle.crt ] && export REQUESTS_CA_BUNDLE=/root/.ccr/ca-bundle.crt
TW_OS="--endpoint https://objectstorage.$OCI_CLI_REGION.oraclecloud.com -ns $TW_OCI_NAMESPACE"
TW_IAAS="--endpoint https://iaas.$OCI_CLI_REGION.oraclecloud.com"
oci_cli() { "$OCI_BIN" "$@"; }
