import { ImageValidationError } from '../../convex/lib/panoramaImage'
import { messages } from '../i18n/text'

const t = messages('helpers')

export function imageProblem(error: unknown): string | undefined {
  return error instanceof ImageValidationError ? t(error.code, error.values) : undefined
}
