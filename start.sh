#!/bin/sh
# Run ./start.sh to start Meno Charts.
cd "$(dirname "$0")" && node server.js --open
