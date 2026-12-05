---
description: Prepare a release of the iPhone app or of the website. Argument - app or site
---
Release: $ARGUMENTS

1. qa-tester: run every check for what is being released and report the numbers.
2. code-reviewer, and security-reviewer when the release contains changes to accounts, payments, the scanner, admin or owner pages: review the commits since the last release of this product in `development/board.yml`.
3. release-manager: if both passed, say what is in the release, set the version (asking the owner first whether the last build number was uploaded), write the release notes for the board, and list the owner's steps one by one. If anything is open, stop and say what.
4. project-manager: add the release to `development/board.yml`, run `python3 tools/devboard.py check` and publish the board.

Nothing is uploaded, deployed, pushed or tagged by an agent: those are the owner's steps.
