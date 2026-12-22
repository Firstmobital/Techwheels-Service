#!/bin/bash
# deploy.sh [git-ref]   (default origin/main)
# SERVICE CRM only: the sales CRM's containers on the same VM are not touched.
# Packs the ref, uploads it to the deploy bucket and runs remote/deploy-src.sh
# on the VM: rebuilds the images and restarts agent-server, agent-host and
# browser-host. The env files on the VM are kept. Takes 5–10 minutes.
. "$(dirname "$0")/lib.sh"
REF=${1:-origin/main}; ROOT=$(git -C "$TW_DIR" rev-parse --show-toplevel)
SHA=$(git -C "$ROOT" rev-parse "$REF")
git -C "$ROOT" archive --format=tar.gz -o "$TW_TMP/src.tgz" "$SHA"
oci_cli os object put $TW_OS -bn "$TW_OCI_BUCKET" --name "ops/service-src-$SHA.tgz" --file "$TW_TMP/src.tgz" --force >/dev/null
echo "uploaded ops/service-src-$SHA.tgz; deploying (this takes several minutes)"
"$(dirname "$0")/run-script.sh" 1500 "$TW_DIR/remote/deploy-src.sh" "SHA=$SHA"
