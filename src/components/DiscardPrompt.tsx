import { useEffect, useSyncExternalStore } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { useText } from '@/i18n/text'
import { useClosingWords } from '@/lib/closingWords'
import {
  closeQuestion,
  currentQuestion,
  discardAndClose,
  noteFocus,
  questionSaving,
  saveAndClose,
  subscribe,
  takeReturnField,
  unsentList,
} from '@/lib/discardQuestion'
import { restoreFocus } from '@/lib/focusVisibility'
import { OUT_OF_USE } from '@/lib/viewHidden'

/* The question before a window closes with unsent text (lib/discardQuestion
   has its state and the closeOrAsk every window's close goes through). */

const SAVE_WORDS = {
  save: {
    question: 'saveQuestion',
    pending: 'savePending',
    several: 'saveSeveralPending',
    busy: 'saving',
  },
  send: {
    question: 'sendQuestion',
    pending: 'sendPending',
    several: 'sendSeveralPending',
    busy: 'sending',
  },
  confirm: {
    question: 'confirmQuestion',
    pending: 'confirmPending',
    several: 'confirmSeveralPending',
    busy: 'confirming',
  },
} as const

/** The one question about unsent text, mounted once at the root. */
export function DiscardPrompt() {
  const t = useText('modals')
  const ask = useSyncExternalStore(subscribe, currentQuestion)
  const saving = useSyncExternalStore(subscribe, questionSaving)
  // the last question's words, for its last render as it closes
  const shown = useClosingWords(!!ask, ask)
  useEffect(() => {
    const record = (event: FocusEvent) => noteFocus(event.target)
    document.addEventListener('focusin', record)
    return () => document.removeEventListener('focusin', record)
  }, [])
  const what = shown?.what ?? []
  const own = shown?.own ?? []
  const saves = shown?.saves
  const alone = what.length === 1 && own.length === 1 ? own[0].question : undefined
  const ownNames = new Set(own.map((lease) => lease.what))
  const others = what.filter((name) => !ownNames.has(name))
  const named = others.length ? others : what
  const commentCount = shown?.commentCount ?? 0
  const fields = unsentList(named, { commentCount, unsent: !saves })
  const several = named.length > 1 || commentCount > 1
  const plain = saves?.filter((save) => !save.question) ?? []
  const verb =
    alone && saves?.length === 1
      ? saves[0].verb
      : plain.length && plain.every((save) => save.verb === 'send')
        ? 'send'
        : 'save'
  const words = saves && SAVE_WORDS[verb]
  const title = alone?.title ?? t(words ? words.question : 'discardQuestion', { fields })
  const plainBody = words
    ? t(several ? words.several : words.pending)
    : t(several ? 'discardSeveralPending' : 'discardPending')
  const body = alone
    ? alone.body
    : [plainBody, ...own.map(({ question }) => question.among(words ? t(verb) : null))].join(' ')
  return (
    <AlertDialog
      open={!!ask}
      onOpenChange={(open) => {
        if (!open) closeQuestion()
      }}
    >
      <AlertDialogContent
        data-discard-prompt
        // no fade-out: a fading question would still hold focus and Escape
        overlayClassName="z-[130] data-[state=closed]:!animate-none"
        className="z-[131] max-h-[92dvh] overflow-y-auto wrap-anywhere data-[state=closed]:!animate-none"
        onCloseAutoFocus={(event) => {
          // back to the text after Keep editing, Escape or a refused save
          const field = takeReturnField()
          if (!field?.isConnected || field.closest(OUT_OF_USE)) return
          event.preventDefault()
          restoreFocus(field)
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="sm:flex-wrap">
          <AlertDialogCancel data-discard-keep>{alone?.keep ?? t('keepEditing')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            data-discard-confirm
            disabled={saving}
            onClick={() => {
              if (ask) discardAndClose(ask)
            }}
          >
            {t('discard')}
          </AlertDialogAction>
          {words && (
            // aria-disabled rather than disabled, so a pressed Save keeps focus
            <Button
              type="button"
              variant="primary"
              data-discard-save
              aria-disabled={saving || undefined}
              className="aria-disabled:cursor-not-allowed aria-disabled:opacity-55"
              onClick={() => {
                if (ask) saveAndClose(ask)
              }}
            >
              {t(saving ? words.busy : verb)}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
