#!/bin/sh
# A shell builtin: the test PATH holds only this shim, and /usr/bin varies by system.
printf '%s\n' "$SSH_AUTH_SOCK"
