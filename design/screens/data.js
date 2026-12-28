// Dữ liệu mẫu cho bản vẽ màn hình aris. Mọi con số tổng đều tính từ các dòng bên dưới.
window.ARIS = (() => {
  const me = { id: 'u-minhanh', name: 'Trần Minh Anh', initial: 'M', role: 'Quản trị', hue: 205 }
  const people = {
    'u-minhanh': me,
    'u-bao': { id: 'u-bao', name: 'Phạm Quốc Bảo', initial: 'B', role: 'Kinh doanh', hue: 28 },
    'u-ha': { id: 'u-ha', name: 'Lê Thu Hà', initial: 'H', role: 'Marketing', hue: 330 },
    'u-huy': { id: 'u-huy', name: 'Đỗ Gia Huy', initial: 'H', role: 'Vận hành', hue: 140 },
  }
  const org = { name: 'An Phát', members: 14 }
  // Ứng dụng đã kết nối, hiện thành hàng icon cạnh nút tài khoản ở chân sidebar.
  const connected = [
    { name: 'Gmail', mark: 'G', color: '#ea6a5e' },
    { name: 'Haravan', mark: 'H', color: '#5b8cff' },
    { name: 'Zalo OA', mark: 'Z', color: '#3d9bff' },
    { name: 'Google Drive', mark: 'D', color: '#e5a93b' },
  ]

  const spaces = [
    {
      id: 'sp-canhan',
      name: 'Cá nhân',
      bots: [
        { id: 'aris', name: 'Aris', mascot: 'aris', time: '09:12', status: 'idle', preview: 'Đã đặt lịch họp với chị Hà lúc 15:00 thứ Ba.' },
        { id: 'mai', name: 'Mai', mascot: 'mai', time: '10:20', status: 'working', preview: 'Đang soạn biên bản họp giao ban…' },
      ],
    },
    {
      id: 'sp-cskh',
      name: 'Chăm sóc khách hàng',
      bots: [
        { id: 'lan', name: 'Lan', mascot: 'tron', time: '10:06', status: 'needs-answer', unread: 1, preview: 'Em tạo routine chạy lúc mấy giờ ạ?' },
        { id: 'lam', name: 'Lâm', mascot: 'lam', time: 'Hôm qua', status: 'idle', preview: 'Đã tổng hợp 12 phản hồi của khách tuần này.' },
      ],
    },
    {
      id: 'sp-kinhdoanh',
      name: 'Kinh doanh',
      bots: [
        { id: 'tin', name: 'Tín', mascot: 'tin', time: 'Thứ 6', status: 'idle', preview: 'Báo cáo doanh thu tháng 10 đã xong.' },
        { id: 'ha', name: 'Hạ', mascot: 'ha', time: 'Thứ 6', status: 'needs-you', preview: '3 bài Facebook đang chờ chị duyệt.' },
      ],
    },
  ]

  const statusText = {
    working: 'Đang làm…',
    'needs-answer': 'Cần câu trả lời',
    'needs-you': 'Cần bạn duyệt',
  }

  // Luồng chat với Lan (bot CSKH). Hôm nay là Chủ nhật 01/11/2026.
  const thread = [
    { kind: 'day', text: 'Hôm nay' },
    { kind: 'user', time: '08:41', text: 'Lan ơi, kiểm tra giúp chị đơn DH-20931 của khách Nguyễn Thu Trang, khách hỏi bao giờ giao.' },
    { kind: 'receipt', text: 'Đã xem Haravan và Gmail', steps: 3, duration: '48 giây' },
    {
      kind: 'bot',
      time: '08:42',
      html: 'Dạ, đơn <strong>DH-20931</strong> gồm 2 sản phẩm, tổng 1.280.000&nbsp;₫, đã rời kho Bình Tân lúc 07:55 sáng nay qua GHN. Dự kiến giao trong ngày <strong>03/11</strong>. Em soạn sẵn email trả lời khách bên dưới. Em cảm ơn chị ạ.',
    },
    {
      kind: 'approval',
      title: 'Gửi email cho khách?',
      fields: [
        ['Đến', 'thutrang.ng@gmail.com'],
        ['Tiêu đề', 'Đơn DH-20931 sẽ được giao ngày 03/11'],
      ],
      body: 'Chào chị Trang, đơn hàng của chị đã rời kho sáng nay và dự kiến giao trong ngày 03/11. Mã vận đơn GHN: GHN8841207. Em cảm ơn chị ạ.',
      state: 'Đã cho phép một lần · 08:43',
    },
    { kind: 'bot', time: '08:43', html: 'Dạ email đã gửi lúc 08:43. Em cảm ơn chị ạ.' },
    { kind: 'day', text: '10:05' },
    { kind: 'user', time: '10:05', text: 'Từ giờ đơn nào trễ quá 2 ngày thì mỗi sáng báo chị nhé.' },
    {
      kind: 'choice',
      time: '10:06',
      question: 'Dạ, em tạo routine "Đơn trễ quá 2 ngày". Em chạy lúc mấy giờ ạ?',
      options: ['07:30 các ngày trong tuần', '08:00 mỗi ngày, kể cả cuối tuần', 'Để chị tự chọn giờ'],
      note: 'Thẻ đang chờ. Chị vẫn nhắn tiếp được bình thường.',
    },
  ]

  // Skill và kết nối của bot Lan (chủ bot: Trần Minh Anh).
  const lanSkills = {
    onlyAssigned: true,
    assigned: [
      { name: 'Tra cứu đơn hàng Haravan', source: 'Công ty', mandatory: true },
      { name: 'Trả lời khách VIP', source: 'Của tôi' },
      { name: 'Xử lý đổi trả', source: 'Công ty' },
    ],
    sharedPool: 14, // skill công ty dùng chung + skill cá nhân của chủ bot
  }
  const lanConnections = {
    onlyAssigned: false,
    apps: [
      { app: 'Gmail', account: 'cskh@anphat.vn', source: 'assigned' },
      { app: 'Haravan', account: 'Haravan công ty', source: 'shared' },
      { app: 'Zalo OA', account: 'Zalo OA An Phát', source: 'shared' },
      { app: 'HubSpot', account: 'Admin đã chặn ứng dụng này', source: 'blocked' },
    ],
  }

  // Máy Team của space CSKH.
  const computer = {
    name: 'Máy Team · CSKH',
    state: 'Đang chạy',
    botsUsing: ['Lan', 'Lâm'],
    url: 'quanly.anphat.vn/don-hang?tre=2',
    orders: [
      { id: 'DH-20877', customer: 'Võ Hoàng Nam', placed: '28/10', late: 4, total: 640000 },
      { id: 'DH-20902', customer: 'Bùi Ngọc Ánh', placed: '29/10', late: 3, total: 2150000 },
      { id: 'DH-20915', customer: 'Lý Minh Khoa', placed: '30/10', late: 2, total: 385000 },
    ],
    routines: [
      { name: 'Đơn trễ quá 2 ngày', when: '07:30 các ngày trong tuần', next: 'Thứ 2, 02/11 · 07:30' },
      { name: 'Tổng hợp phản hồi tuần', when: '17:00 thứ Sáu', next: 'Thứ 6, 06/11 · 17:00' },
    ],
    steps: [
      { text: 'Mở trang đơn hàng, lọc trễ từ 2 ngày', done: true },
      { text: 'Đọc 3 đơn trễ và tình trạng vận chuyển', done: true },
      { text: 'Soạn bản tin buổi sáng cho chị Minh Anh', done: false },
    ],
  }
  computer.lateTotal = computer.orders.reduce((s, o) => s + o.total, 0)

  // Admin Console: skill và kết nối do nhân sự tự tạo.
  const items = [
    { name: 'Trả lời khách VIP', type: 'Skill', owner: 'u-minhanh', bots: ['tron'], lastUsed: '2 giờ trước', uses: 41, status: 'active' },
    { name: 'Báo giá nhanh B2B', type: 'Skill', owner: 'u-bao', bots: ['tin'], lastUsed: 'Hôm qua', uses: 17, status: 'proposed' },
    { name: 'Viết bài Facebook đúng giọng thương hiệu', type: 'Skill', owner: 'u-ha', bots: ['ha'], lastUsed: 'Hôm qua', uses: 23, status: 'proposed' },
    { name: 'Tóm tắt cuộc họp giao ban', type: 'Skill', owner: 'u-huy', bots: ['dev'], lastUsed: '5 ngày trước', uses: 6, status: 'active' },
    { name: 'Gmail · bao.pham@anphat.vn', type: 'Kết nối', owner: 'u-bao', bots: ['tin'], lastUsed: '3 giờ trước', uses: 96, status: 'active', scope: 'Đọc, gửi' },
    { name: 'Google Drive · thuha.le', type: 'Kết nối', owner: 'u-ha', bots: ['ha'], lastUsed: '12 ngày trước', uses: 0, status: 'idle', scope: 'Đọc' },
    { name: 'HubSpot · minhanh.tran', type: 'Kết nối', owner: 'u-minhanh', bots: [], lastUsed: null, uses: 0, status: 'blocked', scope: 'Đọc, ghi' },
    { name: 'Zalo cá nhân · Gia Huy', type: 'Kết nối', owner: 'u-huy', bots: ['dev'], lastUsed: '1 ngày trước', uses: 9, status: 'active', scope: 'Đọc, gửi' },
  ]
  const counts = {
    skills: items.filter((i) => i.type === 'Skill').length,
    connections: items.filter((i) => i.type === 'Kết nối').length,
    proposed: items.filter((i) => i.status === 'proposed').length,
    blocked: items.filter((i) => i.status === 'blocked').length,
    uses30: items.reduce((s, i) => s + i.uses, 0),
  }
  console.assert(counts.skills + counts.connections === items.length, 'tổng loại phải bằng số dòng')

  return { me, people, org, connected, spaces, statusText, thread, lanSkills, lanConnections, computer, items, counts }
})()
