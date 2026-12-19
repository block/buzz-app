import { useLingui } from "@lingui/react/macro";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { FlagIcon } from "../../shared/design-system/icons";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Radio, RadioGroup } from "../../shared/design-system/ui/RadioGroup";
import { Textarea } from "../../shared/design-system/ui/Textarea";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import type { ReportType } from "../relay/messages";
import type { RelayData } from "../relay/service";

/** Same order and copy as Buzz desktop; `other` reads as the fallback. */
const CATEGORIES: readonly (readonly [ReportType, MessageDescriptor])[] = [
  ["spam", msg`Spam`],
  ["profanity", msg`Profanity or hate speech`],
  ["nudity", msg`Nudity or sexual content`],
  ["impersonation", msg`Impersonation`],
  ["malware", msg`Malware or scam`],
  ["illegal", msg`Illegal content`],
  ["other", msg`Other`],
];

type ReportRequest = Readonly<{
  report(type: ReportType, note: string): Promise<void>;
  finalFocus: RefObject<HTMLElement | null>;
}>;

const ReportMessageContext = createContext<
  ((request: ReportRequest) => void) | undefined
>(undefined);

/** Opens the window's report dialog; undefined outside its provider. */
export const useReportMessage = () => useContext(ReportMessageContext);

/** One report dialog above the page, so it outlives the row that opened it. */
export function ReportMessageProvider({
  relay,
  children,
}: {
  /** The selected community; the dialog closes when its session changes. */
  relay?: Pick<RelayData, "snapshot" | "subscribe"> | undefined;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const notify = useToastNotification();
  const [request, setRequest] = useState<ReportRequest>();
  useEffect(() => {
    if (!request || !relay) return;
    // A notification or link can switch community under the modal.
    const session = relay.snapshot().session;
    return relay.subscribe(() => {
      if (relay.snapshot().session !== session) setRequest(undefined);
    });
  }, [request, relay]);
  return (
    <ReportMessageContext value={setRequest}>
      {children}
      {request && (
        <ReportMessageDialog
          report={request.report}
          finalFocus={request.finalFocus}
          close={(submitted) => {
            // A submit can settle after its dialog closed and another opened.
            setRequest((current) =>
              current === request ? undefined : current,
            );
            if (submitted)
              notify(t`Report submitted to community moderators`, "success");
          }}
        />
      )}
    </ReportMessageContext>
  );
}

function ReportMessageDialog({
  report,
  close,
  finalFocus,
}: {
  report(type: ReportType, note: string): Promise<void>;
  close(submitted: boolean): void;
  finalFocus: RefObject<HTMLElement | null>;
}) {
  const { t } = useLingui();
  const formId = useId();
  const reason = useRef<HTMLButtonElement>(null);
  const [category, setCategory] = useState<ReportType | null>(null);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const submit = async () => {
    if (!category || pending) return;
    setPending(true);
    setError("");
    try {
      await report(category, note);
      close(true);
    } catch {
      setError(t`Failed to submit report. Try again.`);
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close(false);
      }}
      dismissOnOutsideClick={false}
      preventClose={pending}
      finalFocus={finalFocus}
      initialFocus={(type) =>
        type === "touch" || window.matchMedia?.("(pointer: coarse)").matches
          ? (reason.current?.closest<HTMLElement>('[role="dialog"]') ?? null)
          : reason.current
      }
      title={
        <span className="flex items-center gap-2">
          <FlagIcon size={16} aria-hidden="true" />
          {t`Report message`}
        </span>
      }
      description={t`Reports go to this community's moderators for review. The author is not notified of who reported them.`}
      actions={
        <>
          <Button disabled={pending} onClick={() => close(false)}>
            {t`Cancel`}
          </Button>
          <Button
            variant="prominent"
            type="submit"
            form={formId}
            disabled={!category}
            loading={pending}
          >
            {t`Submit report`}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void submit();
        }}
      >
        <Field label={t`Reason`} error={error || undefined}>
          <RadioGroup<ReportType | null>
            name="report-reason"
            value={category}
            disabled={pending}
            onValueChange={setCategory}
          >
            {CATEGORIES.map(([value, label], index) => (
              <Radio
                ref={index === 0 ? reason : undefined}
                key={value}
                value={value}
                label={t(label)}
              />
            ))}
          </RadioGroup>
        </Field>
        <Field label={t`Additional context (optional)`}>
          <Textarea
            rows={3}
            placeholder={t`Add anything that helps moderators...`}
            value={note}
            disabled={pending}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
      </form>
    </Dialog>
  );
}
