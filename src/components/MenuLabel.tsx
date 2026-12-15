export function MenuLabel({ children }: { children: string }) {
  return (
    <span className="menu-label" data-label={children}>
      <span>{children}</span>
    </span>
  )
}
