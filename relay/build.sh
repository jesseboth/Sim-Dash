#!/bin/sh
# Builds dist/SimDashRelay.exe (Windows, no console window)
cd "$(dirname "$0")" && go test ./... && GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-H windowsgui -s -w" -o dist/SimDashRelay.exe .
