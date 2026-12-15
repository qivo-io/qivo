export function MenuLabel({ children, reserve }: { children: string; reserve?: string }) {
  return (
    <span className="menu-label" data-label={reserve ?? children}>
      <span className="menu-label-text">{children}</span>
    </span>
  )
}
