#!/bin/bash
# run-script.sh <timeout-seconds> <local-script> [VAR=value ...]
# Uploads a script to the deploy bucket and runs it as root on the VM. The VM
# fetches it with its instance principal (tw-oci, /etc/techwheels/host.conf),
# so the script never travels inside the Run Command text. VAR=value pairs are
# prepended as shell assignments (no secrets: they appear in the bucket object).
. "$(dirname "$0")/lib.sh"
TO=$1; F=$2; shift 2
OBJ="ops/run-$(date +%s%N).sh"
{ for kv in "$@"; do n=${kv%%=*}; [[ $n =~ ^[A-Z_][A-Z0-9_]*$ ]] || { echo "bad variable $n" >&2; exit 2; }; printf 'export %s=%q\n' "$n" "${kv#*=}"; done; cat "$F"; } > "$TW_TMP/script.sh"
oci_cli os object put $TW_OS -bn "$TW_OCI_BUCKET" --name "$OBJ" --file "$TW_TMP/script.sh" --force >/dev/null
rc=0
"$(dirname "$0")/rc.sh" "$TO" <<X || rc=$?
. /etc/techwheels/host.conf; t=\$(mktemp)
tw-oci os object get --endpoint "https://objectstorage.\$REGION.oraclecloud.com" -ns "\$NAMESPACE" -bn "\$BUCKET" --name "$OBJ" --file \$t >/dev/null && sudo bash \$t 2>&1; rm -f \$t
X
oci_cli os object delete $TW_OS -bn "$TW_OCI_BUCKET" --name "$OBJ" --force >/dev/null 2>&1 || true
exit $rc
