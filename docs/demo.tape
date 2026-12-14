# Records docs/demo.mp4 + docs/demo.gif: vhs docs/demo.tape
# Terminal part only (offline); the Actions run and Discord screenshots are appended with ffmpeg.
Output docs/demo.mp4
Output docs/demo.gif
Set Shell bash
Set Width 1280
Set Height 720
Set FontSize 20
Set Theme "Dracula"
Set WindowBar Colorful
Set Padding 20
Set TypingSpeed 25ms

Hide
Type "export PS1='andrei ~ ' && clear" Enter
Show

Type "# oidc-deploy: a GitHub Actions deploy that reads its secret from 1Claw with NO 1Claw key in GitHub" Enter
Sleep 1s
Type "# The job asks GitHub for a short-lived OIDC token (id-token: write)..." Enter
Type "grep -nE 'workflow_dispatch|id-token|node scripts|ONECLAW' .github/workflows/deploy.yml" Enter
Sleep 5s

Type "clear" Enter
Type "# ...and the script swaps it for a 5-minute 1Claw agent JWT, reads ci/deploy-webhook, then proves the policy:" Enter
Type "grep -nE 'agent-token|ci/deploy-webhook|prod/db-password|402' scripts/deploy.ts | cut -c1-110" Enter
Sleep 7s

Type "clear" Enter
Type "# The logic is unit tested with every HTTP call mocked." Enter
Type "npm test 2>&1 | grep -E '^# (tests|pass|fail)'" Enter
Wait@60s
Sleep 4s
Type "# Next: the real run on GitHub Actions, and the message it posted to Discord." Enter
Sleep 4s
