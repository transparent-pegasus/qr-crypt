import { useId } from "react"
import { RefreshCw, TriangleAlert } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/i18n"
import { reloadApplication } from "@/lib/reload"

// Only a reload starts a fresh PQ Worker: after the browser settings allow
// WebAssembly again, or after the Worker latched WORKER_UNAVAILABLE (an hqc5.wasm
// load or startup KAT failure).
export function PqEngineReloadButton() {
  const { t } = useI18n()
  return (
    <Button
      type="button"
      variant="outline"
      className="mt-3 flex h-11 w-fit cursor-pointer focus-visible:ring-2"
      onClick={reloadApplication}
    >
      <RefreshCw aria-hidden="true" />
      {t("pqEngine.reload")}
    </Button>
  )
}

// Shown on each post-quantum surface once the runtime probe confirms that this
// browser blocks WebAssembly; shared-key mode keeps working beside it.
export function WebAssemblyRequiredNotice() {
  const { t } = useI18n()
  const titleId = useId()
  return (
    <Alert role="status" aria-labelledby={titleId}>
      <TriangleAlert aria-hidden="true" />
      <AlertTitle id={titleId}>{t("pqEngine.blocked.title")}</AlertTitle>
      <AlertDescription>
        <p>{t("pqEngine.blocked.body")}</p>
        <PqEngineReloadButton />
      </AlertDescription>
    </Alert>
  )
}
