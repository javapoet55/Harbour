#!/bin/bash
set -euo pipefail
# Compile the same app model and native service doubles as the refresh checks.
exec bash "$(dirname "$0")/check-task-refresh.sh" EmailVerificationChecks
