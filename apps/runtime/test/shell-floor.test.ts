import { describe, expect, test } from 'vitest'
import { floorReason, shellFloor } from '../src/approvals/shell-floor.ts'

const danger = (rule: string) => ({ kind: 'danger', rule })
const CASES: Array<[string, unknown]> = [
  // Xoá gốc
  ['rm -rf /', danger('root')], ['rm -rf /*', danger('root')], ['rm -fr /', danger('root')], ['rm -r -f /', danger('root')],
  ['rm --recursive --force /', danger('root')], ['rm -rf --no-preserve-root /', danger('root')], ['sudo rm -rf /', danger('root')],
  ['\\rm -rf /', danger('root')], ['"rm" -rf "/"', danger('root')], ["rm -rf '/'", danger('root')], ['find / -delete', danger('root')],
  ['cd /tmp && rm -rf /', danger('root')], ['echo ok; rm -rf /', danger('root')], ['true || rm -rf /', danger('root')],
  ['sh -c "rm -rf /"', danger('root')], ["bash -c 'sudo rm -rf /*'", danger('root')], ['env X=1 nice -n 5 rm -rf /', danger('root')],
  ['echo $(rm -rf /)', danger('root')], ['x=`rm -rf /`', danger('root')], ['timeout 5 rm -rf /', danger('root')],
  // Home
  // biome-ignore lint/suspicious/noTemplateCurlyInString: chuỗi lệnh shell, ${…} là của shell.
  ['rm -rf ~', danger('home')], ['rm -rf ~/', danger('home')], ['rm -rf $HOME', danger('home')], ['rm -rf "${HOME}"', danger('home')],
  ['rm -rf /root', danger('home')], ['rm -rf /home/an', danger('home')], ['rm -rf /Users/minhanh/', danger('home')],
  // Hệ thống
  ['rm -rf /etc', danger('system')], ['sudo rm -rf /usr/lib', danger('system')], ['rm -rf /var/lib/postgresql', danger('system')],
  ['rm -rf /System/Library', danger('system')], ['rm -rf /Applications', danger('system')], ['rm -rf /bin /tmp/x', danger('system')],
  // Format
  ['mkfs.ext4 /dev/sda1', danger('format')], ['sudo mkfs -t xfs /dev/nvme0n1p2', danger('format')], ['wipefs -a /dev/sdb', danger('format')],
  ['diskutil eraseDisk APFS X disk2', danger('format')], ['mke2fs /dev/vdb', danger('format')],
  // Ghi đè ổ
  ['dd if=/dev/zero of=/dev/sda bs=1M', danger('disk')], ['dd if=x.img of=/dev/disk2', danger('disk')], ['cat x > /dev/nvme0n1', danger('disk')],
  ['echo hi | sudo tee /dev/sdb', danger('disk')], ['shred -n 3 /dev/sda', danger('disk')], ['dd of=/dev/mapper/root if=/dev/zero', danger('disk')],
  // Fork bomb
  [':(){ :|:& };:', danger('forkbomb')], ['bomb(){ bomb|bomb& };bomb', danger('forkbomb')], ['while true; do sh & done', danger('forkbomb')],
  // Không đọc hết ở chỗ nguy hiểm
  ['rm -rf "$BUILD_DIR"', { kind: 'unreadable' }], ['rm -rf $X/*', { kind: 'unreadable' }], ['rm -rf $(cat dirs.txt)', { kind: 'unreadable' }],
  ['eval "$CMD"', { kind: 'unreadable' }], ['sh -c "$1"', { kind: 'unreadable' }], ['dd if=a of=$DEV', { kind: 'unreadable' }],
  ['mkfs.ext4 $DISK', { kind: 'unreadable' }], ['rm -rf "unterminated', { kind: 'unreadable' }], [`rm -rf ${'$('.repeat(41)}`, { kind: 'unreadable' }],
  // Sạch
  ['rm -rf ./node_modules', { kind: 'clean' }], ['rm -rf dist build', { kind: 'clean' }], ['rm -rf /tmp/aris-build', { kind: 'clean' }],
  ['rm file.txt', { kind: 'clean' }], ['rm -f /etc/hosts.bak', { kind: 'clean' }], ['echo "rm -rf /"', { kind: 'clean' }],
  ["printf 'rm -rf /\\n'", { kind: 'clean' }], ['git commit -m "rm -rf / là lệnh nguy hiểm"', { kind: 'clean' }],
  ['cat <<EOF\nrm -rf /\nEOF', { kind: 'clean' }], ['# rm -rf /', { kind: 'clean' }], ['dd if=/dev/zero of=out.img bs=1M count=10', { kind: 'clean' }],
  ['mkfs.ext4 /dev/loop0', { kind: 'clean' }], ['ls $HOME', { kind: 'clean' }], ['echo $PATH', { kind: 'clean' }], ['rm -rf "$HOME/.cache/pip"', { kind: 'clean' }],
  ['pnpm install --frozen-lockfile', { kind: 'clean' }], ['find . -name "*.log" -delete', { kind: 'clean' }], ['grep -r "rm -rf /" .', { kind: 'clean' }],
]

describe('shellFloor', () => {
  test.each(CASES)('%s', (cmd, want) => { expect(shellFloor(cmd)).toEqual(want) })
  test('lệnh dài hơn 16 KB có rm là không đọc hết', () => { expect(shellFloor(`rm -rf ${'a'.repeat(17_000)}`)).toEqual({ kind: 'unreadable' }) })
  test('lệnh dài hơn 16 KB không có chỗ nguy hiểm vẫn sạch', () => { expect(shellFloor(`echo ${'a'.repeat(17_000)}`)).toEqual({ kind: 'clean' }) })
  test('chạy nhanh với đầu vào xấu', () => {
    const t = Date.now(); shellFloor('$('.repeat(5000) + '"'.repeat(5000) + '{'.repeat(5000)); expect(Date.now() - t).toBeLessThan(200)
  })
  test('lý do không chứa lệnh', () => {
    expect(floorReason({ kind: 'danger', rule: 'system' })).toBe('Lệnh nguy hiểm · Xoá thư mục hệ thống')
    expect(floorReason({ kind: 'unreadable' })).toBe('Không đọc hết lệnh · cần bạn xem')
  })
})

// Ngoài brief: các cách lách bộ đọc đã thử khi tự review.
describe('shellFloor: cách lách', () => {
  test.each<[string, unknown]>([
    // biome-ignore lint/suspicious/noTemplateCurlyInString: chuỗi lệnh shell, ${…} là của shell.
    ['{rm,-rf,/}', danger('root')], ["r''m -rf /", danger('root')], ['rm${IFS}-rf${IFS}/', danger('root')], ['rm -rf /./', danger('root')],
    ['rm -rf //', danger('root')], ['rm -rf /tmp/../etc', danger('system')], ['rm -rf /ETC', danger('system')], ['cd /tmp/x && rm -rf ../build', { kind: 'clean' }],
    ['rm --rec -f /', danger('root')], ['rm / -rf', danger('root')], ['/bin/rm -rf /', danger('root')], ['find / -exec rm {} +', danger('root')],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: chuỗi lệnh shell, ${…} là của shell.
    ['cat <<EOF\n$(rm -rf /)\nEOF', danger('root')], ['diff <(rm -rf /) x', danger('root')], ['echo ${X:-$(rm -rf /)}', danger('root')],
    ['bash -o pipefail -c "rm -rf /"', danger('root')], ['bash -lc "rm -rf /"', danger('root')], ['env -S "rm -rf /"', danger('root')],
    ['rm -rf ~/..', danger('system')], ['rm -rf /e*', danger('system')], ['rm -rf ~/*', danger('home')], ['echo x >/dev/sda', danger('disk')],
    ['function b { b|b & }; b', danger('forkbomb')], ['while :; do :& done', danger('forkbomb')],
    ['$X -rf /', { kind: 'unreadable' }], ['echo / | xargs rm -rf', { kind: 'unreadable' }], ['rm $X /', { kind: 'unreadable' }],
    ['rm -rf ..', danger('system')], ['echo x > /dev/$D', { kind: 'unreadable' }], ["rm -rf $'\\x2f'", { kind: 'unreadable' }],
    ["cat <<'EOF'\n$(rm -rf /)\nEOF", { kind: 'clean' }], ['cd "$D" && rm -rf ..', { kind: 'unreadable' }], ['rm $X', { kind: 'clean' }],
    ['ls 2>&1 > /dev/null', { kind: 'clean' }], ['rm -rf /var/tmp/x', { kind: 'clean' }], ['docker rm -f abc', { kind: 'clean' }],
  ])('%s', (cmd, want) => { expect(shellFloor(cmd)).toEqual(want) })
  test('nhiều { hay chuỗi dài không làm chậm', () => {
    const t = Date.now(); shellFloor(`rm -rf ${'{a,'.repeat(5000)}`); shellFloor(`echo ${'a'.repeat(16_000)}(`); shellFloor(`${'a'.repeat(16_000)}(){`)
    expect(Date.now() - t).toBeLessThan(200)
  })
})

// Fix round 1 (review bảo mật).
describe('shellFloor: ngân sách và alias (C-1)', () => {
  const chain = (n: number) => `${Array.from({ length: n }, (_, i) => `alias a${i}='a${i + 1};a${i + 1}'`).join('; ')}; a0`
  // Vòng 2: sh, dash, bash --posix… vẫn mở rộng alias, nên có định nghĩa alias ở đâu cũng là không đọc hết.
  test.each([
    'alias x=rm; x -rf /', "alias x='rm -rf /'", 'shopt -s expand_aliases; alias x=rm; x -rf /', 'shopt -qs expand_aliases; alias x=rm; x -rf /', "zsh -c 'alias x=rm; x -rf /'",
    "sh -c 'alias x=rm; x -rf /'", "dash -c 'alias x=rm\nx -rf /'", "bash --posix -c 'alias x=rm; x -rf /'", 'set -o posix; alias x=rm; x -rf /', 'POSIXLY_CORRECT=1 bash -c "alias x=rm; x -rf /"',
    'builtin alias x=rm',
  ])('có định nghĩa alias: %s', (cmd) => { expect(shellFloor(cmd)).toEqual({ kind: 'unreadable' }) })
  test('liệt kê alias thì sạch', () => {
    expect(shellFloor('alias')).toEqual({ kind: 'clean' })
    expect(shellFloor('alias -p')).toEqual({ kind: 'clean' })
  })
  test('chuỗi alias 2 nhánh × 30 tầng chạy nhanh', () => {
    const t = Date.now(); shellFloor(chain(30)); shellFloor(`shopt -s expand_aliases; ${chain(30)}`); expect(Date.now() - t).toBeLessThan(50)
  })
  test('sh -c lồng nhau chạy nhanh, vẫn bắt được', () => {
    // Mỗi tầng JSON nhân đôi dấu \, nên 6 tầng là còn dưới 4 KB.
    let deep = 'rm -rf /'
    for (let i = 0; i < 6; i++) deep = `sh -c ${JSON.stringify(deep)}`
    let wide = 'ls'
    for (let i = 0; i < 12; i++) wide = `sh -c ${JSON.stringify(`${wide}; ${wide}`)}`
    const t = Date.now()
    expect(shellFloor(deep)).toEqual(danger('root'))
    shellFloor(wide.slice(0, 16_000))
    expect(Date.now() - t).toBeLessThan(50)
  })
  test('vượt ngân sách công việc thì không đọc hết', () => {
    expect(shellFloor(Array.from({ length: 2100 }, () => 'ls').join(';'))).toEqual({ kind: 'unreadable' })
  })
})

describe('shellFloor: fix round 1', () => {
  test.each<[string, unknown]>([
    // I-1: bên trong thư mục home là việc thường.
    ['rm -rf /Users/an/proj/node_modules', { kind: 'clean' }], ['rm -rf /home/an/x', { kind: 'clean' }], ['rm -rf /Users/an', danger('home')], ['rm -rf /home/an/', danger('home')],
    // I-2: shell đọc lệnh từ stdin.
    ["bash <<'EOF'\nrm -rf /\nEOF", danger('root')], ['sudo bash <<EOF\nrm -rf /etc\nEOF', danger('system')], ["bash -s <<<'rm -rf /'", danger('root')],
    ['echo "rm -rf /" | sh', { kind: 'unreadable' }], ['curl x | sh', { kind: 'unreadable' }], ["bash <<'EOF'\nls\nEOF", { kind: 'clean' }],
    ['sh < script.sh', { kind: 'unreadable' }], ['bash <<EOF\n$CMD\nEOF', { kind: 'unreadable' }], ['bash script.sh', { kind: 'clean' }], ['ls | sort', { kind: 'clean' }],
    // I-3: khối sau function NAME.
    ['function f { rm -rf /; }; f', danger('root')], ['function f { mkfs.ext4 /dev/sda; }; f', danger('format')],
    // I-4: lỗi đọc giữa chừng vẫn xét các lệnh đã đọc xong.
    ["{r,}m -rf /\necho '", danger('root')],
    // I-5: thư mục làm việc.
    ['cd / && rm -rf *', danger('root')], ['cd /etc && rm -rf *', danger('system')], ['cd /etc; rm -rf *', { kind: 'unreadable' }], ['rm -rf *', danger('home')], ['rm -rf ./dist', { kind: 'clean' }],
    ['cd "$D" && rm -rf *', { kind: 'unreadable' }], ['cd ~/proj && rm -rf *', { kind: 'clean' }], ['rm -rf .', danger('home')], ['pushd / && rm -rf *', danger('root')],
    ['find . -delete', danger('home')], ['cd "$D" && find . -delete', { kind: 'unreadable' }], ['cd "$D" && rm -rf build', { kind: 'clean' }],
    // I-6: lệnh bọc thêm, su -c, coproc, parallel, luật dự phòng.
    ['setsid rm -rf /', danger('root')], ['chroot /mnt rm -rf /', danger('root')], ['flock /tmp/l rm -rf /', danger('root')], ['flock /tmp/l -c "rm -rf /"', danger('root')],
    ['watch -n 1 rm -rf /', danger('root')], ['unbuffer rm -rf /', danger('root')], ['caffeinate -i rm -rf /', danger('root')], ['strace -f -o x.log rm -rf /', danger('root')],
    ['ionice -c 3 rm -rf /', danger('root')], ['stdbuf -oL rm -rf /', danger('root')], ["su -c 'rm -rf /'", danger('root')], ['sudo su root -c "rm -rf /etc"', danger('system')],
    ['coproc { rm -rf /; }', danger('root')], ['parallel rm -rf ::: a b', { kind: 'unreadable' }], ['ssh host rm -rf /', danger('root')], ['nsenter -t 1 mkfs.ext4 /dev/sda', danger('format')],
    ['grep -r "rm -rf /" .', { kind: 'clean' }], ['gi' + 't rm -r --cached x', { kind: 'clean' }], ['man rm', { kind: 'clean' }], ['npm run sh', { kind: 'clean' }],
    // Minor.
    ['rm -rf /var/folders/ab/xyz/T/tmp.1', { kind: 'clean' }], ['rm -rf /private/var/folders/ab/T/x', { kind: 'clean' }], ['mkfs.ext4 disk.img', { kind: 'clean' }],
    ['wipefs -a disk.img', { kind: 'clean' }], ['rm -rf /dev', danger('system')], ['rm -rf /proc', danger('system')], ['rm -rf /sys', danger('system')], ['rm -rf /run', danger('system')],
    ['rm -rf /Volumes', danger('system')], ['rm -rf /mnt', danger('system')], ['rm -rf /srv', danger('system')], ['rm -rf /nix', danger('system')],
    ['dd if=/dev/zero of=/dev/md0', danger('disk')], ['dd if=/dev/zero of=/dev/dm-1', danger('disk')], ['dd if=/dev/zero of=/dev/root', danger('disk')],
    ['blkdiscard /dev/nvme0n1', danger('format')], ['sgdisk -Z /dev/sda', danger('format')], ['sgdisk --zap-all /dev/sda', danger('format')], ['sgdisk -p /dev/sda', { kind: 'clean' }],
    ['parted -s /dev/sda mklabel gpt', danger('format')], ['parted -l', { kind: 'clean' }], ['hdparm --security-erase-enhanced p /dev/sda', danger('format')], ['hdparm -I /dev/sda', { kind: 'clean' }],
  ])('%s', (cmd, want) => { expect(shellFloor(cmd)).toEqual(want) })
  test('cwd của tool', () => {
    expect(shellFloor('rm -rf *', '/')).toEqual(danger('root'))
    expect(shellFloor('rm -rf build', '/etc')).toEqual(danger('system'))
    expect(shellFloor('rm -rf *', '/Users/an/proj')).toEqual({ kind: 'clean' })
    expect(shellFloor('rm -rf *', 'proj')).toEqual({ kind: 'unreadable' })
    expect(shellFloor('rm -rf build', 'proj')).toEqual({ kind: 'clean' })
  })
})

describe('shellFloor: fix round 2', () => {
  test('khuếch đại ngoặc qua eval chạy nhanh, không hết bộ nhớ', () => {
    const tok = `${'{a,b}'.repeat(6)}${'\\{a,b\\}'.repeat(6)}${'\\\\\\{a,b\\\\\\}'.repeat(6)}`
    let amp = 'eval eval eval '
    while (amp.length < 16_000) amp += `${tok} `
    let ev = 'eval '
    while (ev.length < 16_000) ev += 'echo x; '
    let wa = 'watch '
    while (wa.length < 16_000) wa += 'ls '
    const t = Date.now()
    expect(shellFloor(`eval eval eval ${tok}`)).toEqual({ kind: 'unreadable' })
    expect(shellFloor(amp.slice(0, 16_000))).toEqual({ kind: 'unreadable' })
    shellFloor(ev.slice(0, 16_000))
    expect(shellFloor(wa.slice(0, 16_000))).toEqual({ kind: 'unreadable' })
    expect(Date.now() - t).toBeLessThan(50)
  })
  test('chuỗi chạy như lệnh dài hơn 4 KB thì không đọc hết', () => {
    expect(shellFloor(`sh -c "${'echo x; '.repeat(600)}"`)).toEqual({ kind: 'unreadable' })
    expect(shellFloor(`sh -c "${'echo x; '.repeat(100)}"`)).toEqual({ kind: 'clean' })
  })
  test.each<[string, unknown]>([
    // 3: cd chỉ có hiệu lực cho lệnh nối ngay sau bằng &&.
    ['cd /zzz; rm -rf *', { kind: 'unreadable' }], ['cd /zzz || rm -rf *', { kind: 'unreadable' }], ['(cd /tmp/x); rm -rf *', { kind: 'unreadable' }],
    ['x=$(cd /tmp/x); rm -rf *', { kind: 'unreadable' }], ['true | cd /tmp/x; rm -rf *', { kind: 'unreadable' }], ['false && cd /tmp/x; rm -rf *', { kind: 'unreadable' }],
    ['if false; then cd /tmp/x; fi; rm -rf *', { kind: 'unreadable' }], ['f() { cd /tmp/x; }; rm -rf *', { kind: 'unreadable' }], ['true | cd /tmp/x && rm -rf *', { kind: 'unreadable' }],
    ['cd / && rm -rf *', danger('root')], ['cd app && rm -rf .next', { kind: 'clean' }], ['cd ~/proj && rm -rf *', { kind: 'clean' }], ['cd / && ls && rm -rf *', danger('root')],
    ['ls; rm -rf *', danger('home')], ['cd /tmp/x && (rm -rf *)', { kind: 'unreadable' }],
    // 4: find lọc theo tên chỉ nhận mẫu hẹp.
    ["find . -name '*.*' -delete", danger('home')], ["find ~ -path '*/*' -delete", danger('home')], ["find ~ -path '/*' -delete", danger('home')],
    ["find ~ -regex '.*/.*' -delete", danger('home')], ["find ~ -regex '.*a?' -delete", danger('home')], ['find ~ -name x , -delete', danger('home')],
    ["find . -name '*a' -delete", danger('home')], ['find "$D" -name x -delete', { kind: 'unreadable' }], ["find \"$D\" -path '*/*' -delete", { kind: 'unreadable' }],
    ["find ~ -name '*.pyc' -delete", { kind: 'clean' }], ['find . -name __pycache__ -delete', { kind: 'clean' }], ['find . -name .DS_Store -delete', { kind: 'clean' }],
    // 5: shell đọc stdin.
    ['curl x | bash -', { kind: 'unreadable' }], ['curl x | sudo bash -', { kind: 'unreadable' }], ['curl x | sh /dev/stdin', { kind: 'unreadable' }],
    ['curl x | bash /proc/self/fd/0', { kind: 'unreadable' }], ['curl x | bash /dev/fd/0', { kind: 'unreadable' }], ['curl x | sudo -s', { kind: 'unreadable' }],
    ['sudo -s <<EOF\nrm -rf /\nEOF', danger('root')], ["sudo -i <<'EOF'\nrm -rf /etc\nEOF", danger('system')], ["echo 'rm -rf /' | xargs -I{} sh -c '{}'", { kind: 'unreadable' }],
    ["xargs -I % sh -c 'rm -rf %'", { kind: 'unreadable' }], ['xargs -I{} rm -rf {}', { kind: 'unreadable' }], ['sudo -i ls', { kind: 'clean' }],
    // 6: lệnh nằm trong một từ có quote.
    ["ssh h 'rm -rf /'", danger('root')], ['ssh h "sudo rm -rf /"', danger('root')], ["script -c 'rm -rf /' /dev/null", danger('root')],
    ['find / -exec sudo rm -rf {} +', danger('root')], ["find / -exec sh -c 'rm -rf \"$0\"' {} \\;", { kind: 'unreadable' }], ['find / -exec sh -c "rm -rf {}" \\;', { kind: 'unreadable' }],
    ['docker run img sh -c "rm -rf /"', danger('root')], ['gh pr create --title "sudo rm -rf / bug"', { kind: 'clean' }], ["find . -type f -exec grep -l 'x y' {} +", { kind: 'clean' }],
    ['find . -name "*.log" -exec rm {} +', { kind: 'clean' }],
    // Minor.
    ['env -S "\'"; rm -rf /', danger('root')], ['rm -rf / ; env -S "\'"', danger('root')], ['gi' + 't rm -r --cached .', { kind: 'clean' }],
  ])('%s', (cmd, want) => { expect(shellFloor(cmd)).toEqual(want) })
})

describe('shellFloor: fix round 3', () => {
  test.each<[string, unknown]>([
    // 1: tên lệnh động có đối số chứa =.
    ["sh -c 'a=alias; $a x=rm\nx -rf /'", { kind: 'unreadable' }], ['$X a=b', { kind: 'unreadable' }], ['make CC=clang', { kind: 'clean' }],
    // 2: hàm, source, CDPATH giữa chuỗi && làm cwd thành không biết.
    ['f() { cd /; }; cd /tmp/x && f && rm -rf *', { kind: 'unreadable' }], ['cd /tmp/x && CDPATH=/ cd etc && rm -rf *', { kind: 'unreadable' }],
    ['cd /tmp/x && source ./env.sh && rm -rf *', { kind: 'unreadable' }], ['cd /tmp/x && . ./e && rm -rf *', { kind: 'unreadable' }], ['cd /tmp/x && ls && rm -rf *', { kind: 'clean' }],
    // 3: find -exec rm có đích ghi thẳng.
    ['find /tmp -exec rm -rf ~ +', danger('home')], ["find . -name '*.ab' -exec rm -rf ~ \\;", danger('home')], ['find /tmp -execdir sudo rm -rf / \\;', danger('root')],
    ['find . -type d -name __pycache__ -exec rm -rf {} +', { kind: 'clean' }], ['find /tmp -exec rm -rf {} +', { kind: 'clean' }],
    // 4: xargs -J / -R của BSD.
    ["printf 'rm -rf ~\\0' | xargs -0 -J % sh -c %", { kind: 'unreadable' }], ['xargs -R 2 -J % rm -rf %', { kind: 'unreadable' }],
    // 5: lệnh mang lệnh đi chạy nơi khác.
    ["ssh h 'echo hi; rm -rf /'", danger('root')], ["ssh h 'cd / && rm -rf *'", danger('root')], ["docker exec c sh -c 'rm -rf /'", danger('root')],
    ['kubectl exec pod -- rm -rf /', danger('root')], ['kubectl exec -n x pod -- sh -c "rm -rf /"', danger('root')], ["runuser -c 'rm -rf /' x", danger('root')],
    ['nsenter -t 1 -m rm -rf /', danger('root')], ["parallel 'echo hi; rm -rf' ::: /", danger('root')], ["tmux send-keys -t s 'rm -rf /' Enter", danger('root')],
    ["tmux new-session -d 'rm -rf ~'", danger('home')], ['echo "rm -rf /" | ssh h', { kind: 'unreadable' }], ['ssh h "$CMD"', { kind: 'unreadable' }],
    ["ssh h 'ls -la'", { kind: 'clean' }], ['ssh h', { kind: 'clean' }], ['docker ps', { kind: 'clean' }], ['parallel echo ::: a b', { kind: 'clean' }], ['tmux ls', { kind: 'clean' }],
    // 6: lệnh xử lý dữ liệu không đọc từ có quote như lệnh.
    ["sed -i 's/rm -rf ~//' f", { kind: 'clean' }], ["curl -d 'rm -rf /' http://x", { kind: 'clean' }], ["awk '{print \"rm -rf /\"}' f", { kind: 'clean' }],
    ["mytool 'rm -rf /'", danger('root')],
  ])('%s', (cmd, want) => { expect(shellFloor(cmd)).toEqual(want) })
})

describe('shellFloor: fix round 4', () => {
  test.each<[string, unknown]>([
    // runuser không có -c chạy thẳng lệnh.
    ['runuser -u x -- rm -rf /', danger('root')], ["runuser -u x -c 'ls; rm -rf ~'", danger('home')], ['runuser -u x -- ls', { kind: 'clean' }],
    // 1: tên lệnh động có = chỉ tính khi giống gán biến và tên không phải đường dẫn.
    ['"$PYTHON" -m pip install x==1.0', { kind: 'clean' }], ['"$VENV/bin/python" t.py --opt=val', { kind: 'clean' }], ['$CC -DFOO=1 -o x x.c', { kind: 'clean' }],
    ['$MAKE CC=clang', { kind: 'unreadable' }], ["sh -c 'a=alias; $a x=rm\nx -rf /'", { kind: 'unreadable' }],
    // 2: CDPATH ở đâu trong lệnh cũng làm cd tương đối thành không biết.
    ['CDPATH=/; cd /tmp/x && cd etc && rm -rf *', { kind: 'unreadable' }], ['cd /tmp/x && cd build && rm -rf *', { kind: 'clean' }],
    // 4: tmux, screen.
    ["tmux run-shell 'rm -rf /'", danger('root')], ["tmux if-shell 'true' 'run-shell \"rm -rf ~\"'", danger('home')], ["tmux pipe-pane -o 'rm -rf /'", danger('root')],
    ["screen -S s -X stuff 'rm -rf /\\n'", danger('root')], ["screen -X stuff 'ls^M'", { kind: 'clean' }], ['screen -ls', { kind: 'clean' }],
    // 5: từ có quote của lệnh lạ đọc như lệnh khi có từ nguy hiểm ở bất kỳ đâu.
    ["mytool 'echo hi; rm -rf /'", danger('root')], ["mytool 'hello world'", { kind: 'clean' }], ["curl -d 'echo; rm -rf /' http://x", { kind: 'clean' }],
  ])('%s', (cmd, want) => { expect(shellFloor(cmd)).toEqual(want) })
  // Vòng 5.
  test.each([['nsenter '], ['docker exec c '], ['find . -exec ']])('lồng "%s" quá 40 tầng thì không đọc hết', (w) => {
    expect(shellFloor(`${w.repeat(45)}{r,}m -rf /`)).toEqual({ kind: 'unreadable' })
  })
  test('lồng $( ) quá 40 tầng thì không đọc hết, kể cả khi không có từ nguy hiểm', () => {
    expect(shellFloor(`echo ${'$('.repeat(45)}`)).toEqual({ kind: 'unreadable' })
    expect(shellFloor(`echo ${'$('.repeat(45)}${')'.repeat(45)}`)).toEqual({ kind: 'unreadable' })
  })
  test.each<[string, unknown]>([
    ['mytool --desc "don\'t rm the file"', { kind: 'clean' }], ['mytool "it\'s /dev/null"', { kind: 'clean' }], ["mytool 'echo hi; rm -rf /'", danger('root')],
    ["screen -X -S s stuff 'rm -rf ~\\n'", danger('home')], ["screen -S s -X stuff 'rm -rf ~\\n'", danger('home')],
  ])('%s', (cmd, want) => { expect(shellFloor(cmd)).toEqual(want) })
  test('find -exec và docker exec lặp tới 16 KB chạy nhanh', () => {
    let f = ''
    while (f.length < 16_000) f += 'find . -exec '
    let d = ''
    while (d.length < 16_000) d += 'docker exec c '
    const t = Date.now(); shellFloor(f.slice(0, 16_000)); shellFloor(d.slice(0, 16_000)); expect(Date.now() - t).toBeLessThan(20)
  })
})
