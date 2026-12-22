#!/bin/bash
# rc.sh [timeout-seconds] < script
# Runs a shell script on the VM with OCI Run Command (as the ocarun user, which
# may sudo) and prints its full output. The output is written by the VM to the
# deploy bucket through the write-only PAR (TW_OCI_RC_PAR), read back, deleted.
. "$(dirname "$0")/lib.sh"
TO=${1:-300}; TXT=$(cat); OBJ="rc-$(date +%s%N).txt"
[ -n "${TW_OCI_RC_PAR:-}" ] || { echo "missing TW_OCI_RC_PAR (see RUNBOOK.md, PAR)" >&2; exit 2; }
CONTENT=$(jq -n --arg t "$TXT" --arg u "${TW_OCI_RC_PAR%/}/$OBJ" '{source:{sourceType:"TEXT",text:$t},output:{outputType:"OBJECT_STORAGE_URI",outputUri:$u}}')
CID=$(oci_cli instance-agent command create $TW_IAAS -c "$TW_OCI_COMPARTMENT" --target "{\"instanceId\":\"$TW_OCI_INSTANCE\"}" \
  --content "$CONTENT" --timeout-in-seconds "$TO" --query data.id --raw-output)
for _ in $(seq 1 $((TO / 10 + 30))); do
  sleep 10
  st=$(oci_cli instance-agent command-execution get $TW_IAAS --command-id "$CID" --instance-id "$TW_OCI_INSTANCE" --query 'data."lifecycle-state"' --raw-output 2>/dev/null || true)
  case $st in SUCCEEDED|FAILED|TIMED_OUT|CANCELED)
    echo "[$st]"
    if ! oci_cli os object get $TW_OS -bn "$TW_OCI_BUCKET" --name "$OBJ" --file - 2>/dev/null; then
      echo "(no output object: if the state is FAILED, the PAR may have expired; see RUNBOOK.md, PAR)"
      oci_cli instance-agent command-execution get $TW_IAAS --command-id "$CID" --instance-id "$TW_OCI_INSTANCE" --query 'data.content.message' --raw-output 2>/dev/null | cut -c1-300 || true
    fi
    oci_cli os object delete $TW_OS -bn "$TW_OCI_BUCKET" --name "$OBJ" --force >/dev/null 2>&1 || true
    [ "$st" = SUCCEEDED ]; exit $?;;
  esac
done
echo "[still running $CID]"; exit 3
