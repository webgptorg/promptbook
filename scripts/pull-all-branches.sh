#!/usr/bin/env bash

git fetch --all || exit $?;
git branch -r | grep -v '\->' | while read remote; do git switch "${remote#origin/}" && git pull --no-rebase --no-edit || exit $?; done;
