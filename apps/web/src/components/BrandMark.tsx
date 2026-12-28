/** Dấu Aris (public/brand/aris-mark.svg). Trang trí: tên đọc do chữ đi kèm hay nhãn của nút bao ngoài. */
export function BrandMark({ size = 32 }: { size?: number }) {
  return <img className="brand-mark" src="/brand/aris-mark.svg" width={size} height={size} alt="" />
}
