#!/bin/bash
# pc-build.sh <Unity.exe> <project folder> <editor method>
# Runs on the PC. Starts Unity without its window, runs one editor method, and prints Unity's whole log.
# Never -nographics: shaders and pictures need the graphics card.
set -u
[ $# -eq 3 ] || { echo "usage: pc-build.sh <Unity.exe> <project folder> <editor method>"; exit 2; }
unity=$1 project=$2
# under WSL the editor is a Windows program: started by its Linux path, given Windows paths
if command -v wslpath > /dev/null; then
  case $unity in [A-Za-z]:*) unity=$(wslpath -u "$unity") ;; esac
  project=$(wslpath -w "$project")
fi
[ -x "$unity" ] || { echo "Unity is not at $unity"; exit 1; }
cd "$2" || exit 1
exec "$unity" -batchmode -quit -projectPath "$project" -logFile - -executeMethod "$3" < /dev/null
