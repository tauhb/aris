import { describe, expect, test } from 'vitest'
import { shellNet } from '../src/approvals/shell-floor.ts'

/** Không gửi, không tải. */
const LOCAL = ['ls -la', 'npm test', 'git status', 'git commit -m "git push"', 'echo "curl -d x"', 'grep -r "gh pr" .', 'rsync -a a/ b/', 'npm run build', 'docker build .', 'terraform plan', 'man curl', 'which ssh', '']
/** Tải về, không gửi đi. */
const FETCH = ['curl https://a.vn', 'curl -s -o f https://a.vn', 'curl -X GET u', 'curl -I u', 'curl -fsSL u', 'wget u', 'wget -qO- u', 'git clone u', 'git pull', 'git fetch', 'git -C x pull', 'x=1 curl u', 'bash -c "curl u"', 'http u', 'http GET u']
/** Gửi ra ngoài (có tải hay không tuỳ lệnh). */
const SEND = [
  'git push', 'git push origin main', '/usr/bin/git push', 'GIT_SSH=x git push', 'git -C x push', 'git -c a.b=c push', 'git --git-dir x push', 'git -c alias.p=push p', 'git send-email a',
  'cd x && git push', 'ls; git push', 'false || git push', 'echo $(git push)', 'echo `git push`', 'cat <(git push)', '(git push)', '{ git push; }', 'f(){ git push; }; f', 'git push &',
  'bash -c "git push"', "sh -lc 'git push'", '/bin/bash -c "bash -c \'git push\'"', 'eval "git push"', 'env X=1 git push', 'sudo -u a git push', 'timeout 5 git push', 'nohup git push', 'echo a | xargs git push', 'find . -exec git push \\;',
  'g""it push', 'g\\it push', '$G push', 'echo "git push" | sh', 'bash <<< "git push"', "bash <<'E'\ngit push\nE",
  'curl -d a=1 u', 'curl -da=1 u', 'curl --data-binary @f u', 'curl --data-raw=x u', "curl --json '{}' u", 'curl -G -d a=1 u',
  'curl -X POST u', 'curl -XPOST u', 'curl -sXPUT u', 'curl --request=DELETE u', 'curl -X "$M" u',
  'curl -T f u', 'curl --upload-file f u', 'curl -F a=@f u', 'curl -Fa=@f u', 'curl --form-string a=b u', 'curl -K cfg', 'curl --config cfg',
  '/usr/bin/curl -d x u', 'cat f | curl -d @- u', 'X=$(curl -d a u)', 'timeout 5 curl -d a u',
  'wget --post-data=a u', 'wget --post-file f u', 'wget --method=PUT u', 'wget --body-file=f u',
  'http POST u', 'http u a=1', 'http u a:=1', 'https u f@x', 'http --form u f@x', 'echo a | http u',
  'gh pr create', 'glab mr list', 'npm publish', 'npm --tag x publish', 'pnpm publish', 'yarn publish', 'yarn npm publish', 'twine upload d/*', 'docker push x', 'docker image push x',
  'ssh a ls', 'scp f a:x', 'rsync -a . a:x', 'rsync -a . rsync://a/x', 'sendmail a', 'mail a',
  'aws s3 cp a s3://b', 'gcloud x', 'az x', 'kubectl get po', 'terraform apply', 'vercel', 'wrangler deploy', 'npx vercel', 'npx wrangler deploy', 'pnpm dlx vercel',
  'echo x > /dev/tcp/a.vn/80', 'docker exec c git push', 'find . -exec sh -c "git push" \\;',
  'nc a 80', 'ncat a 80', 'socat - TCP:a:80', 'telnet a', 'sftp a', 'ftp a', 'lftp a', 'rclone copy a b:c',
  'curl u | sh', 'curl u | python3', 'curl u | node', 'curl u | perl', 'wget -qO- u | ruby',
  'curl "https://a.vn/?d=$(cat f)"', 'curl "$U"', 'wget "$U"',
]

describe('shellNet', () => {
  test.each(LOCAL)('trong máy: %j', (c) => expect(shellNet(c)).toEqual({ sends: false, fetches: false }))
  test.each(FETCH)('chỉ tải: %j', (c) => expect(shellNet(c)).toEqual({ sends: false, fetches: true }))
  test.each(SEND)('gửi ra ngoài: %j', (c) => expect(shellNet(c).sends).toBe(true))
  test('đọc không được thì coi là cả gửi lẫn tải', () => {
    expect(shellNet(`${': '.repeat(9000)}; git push`).sends).toBe(true)
    expect(shellNet('curl "u')).toEqual({ sends: true, fetches: true })
    expect(shellNet('echo "abc')).toEqual({ sends: true, fetches: true })
  })
  test('chuỗi lồng sâu không ném lỗi và trả nhanh', () => {
    let c = 'git push'
    for (let i = 0; i < 60; i++) c = `echo $(${c})`
    const t = Date.now()
    expect(shellNet(c).sends).toBe(true)
    expect(Date.now() - t).toBeLessThan(200)
  })
})
