const SHORT_TITLE_LENGTH = 50

export const clampedTitleTip = (title: string): string | undefined =>
  title.length > SHORT_TITLE_LENGTH ? title : undefined
