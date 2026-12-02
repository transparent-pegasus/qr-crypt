import { useEffect, useState } from "react"
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Database,
  Eraser,
  ShieldAlert,
  Trash2,
  TriangleAlert,
  XCircle,
} from "lucide-react"
import { toast } from "sonner"
import {
  armMaintenanceToken,
  disarmMaintenanceToken,
  getDefaultBootController,
} from "@/app/boot/boot-controller"
import { useMaintenanceToken } from "@/hooks/use-maintenance-token"
import { performUserRequestedReset } from "@/app/boot/wipe-coordinator"
import { useFeatureSupport } from "@/app/feature-support"
import {
  useTheme,
  useTransientClear,
  type Theme,
} from "@/app/providers"
import { WebAssemblyRequiredNotice } from "@/components/pq-engine-notice"
import { usePwaOfflineReady } from "@/components/pwa-offline-ready"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useKeys } from "@/hooks/use-keys"
import { usePreferences } from "@/hooks/use-preferences"
import { useWebAssemblyRuntime } from "@/hooks/use-webassembly-runtime"
import {
  LanguageSelect,
  useI18n,
  type MessageKey,
} from "@/i18n"
import type { Preferences, UiAlgorithm } from "@/schemas/domain"
import { env } from "@/schemas/env-schema"
import {
  RESET_CHURN_MB_MAX,
  RESET_CHURN_MB_MIN,
  TRANSFER_TIMEOUT_MINUTES_MAX,
  TRANSFER_TIMEOUT_MINUTES_MIN,
} from "@/lib/limits"
import { isStandalone } from "@/lib/feature-detect"
import { reloadApplication } from "@/lib/reload"
import {
  DELETE_ALL_CONFIRMATION,
  DISABLE_WIPE_CONFIRMATION,
  KEEP_KEYS_CONFIRMATION,
} from "@/pages/settings-confirmations"
import { clearAllKeys } from "@/storage/key-repository"
import { clearAllIdentities } from "@/storage/pq-identity-repository"

type TypedDeleteAction = "keys" | "reset"

export function SettingsPage() {
  const { t } = useI18n()
  const features = useFeatureSupport()
  const { theme, setTheme } = useTheme()
  const { clearTransient } = useTransientClear()
  const maintenanceToken = useMaintenanceToken()
  const { refresh: refreshKeys } = useKeys()
  const {
    preferences,
    loading: preferencesLoading,
    error: preferencesError,
    updatePreferences,
  } = usePreferences()
  const pwa = usePwaOfflineReady()
  const pqBlocked = useWebAssemblyRuntime() === false
  const [error, setError] = useState<MessageKey | null>(null)
  const [typedAction, setTypedAction] = useState<TypedDeleteAction | null>(null)
  const [deleteConfirmation, setDeleteConfirmation] = useState("")
  const [securityOpen, setSecurityOpen] = useState(true)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [working, setWorking] = useState(false)
  const [wipeOffOpen, setWipeOffOpen] = useState(false)
  const [wipeOffConfirmation, setWipeOffConfirmation] = useState("")
  const [wipeOffAcknowledged, setWipeOffAcknowledged] = useState(false)
  const [maintenanceOpen, setMaintenanceOpen] = useState(false)
  const [maintenanceConfirmation, setMaintenanceConfirmation] = useState("")
  const [maintenanceAcknowledged, setMaintenanceAcknowledged] = useState(false)
  const [navigatorOnline, setNavigatorOnline] = useState(() => navigator.onLine)

  useEffect(() => {
    const sync = () => setNavigatorOnline(navigator.onLine)
    window.addEventListener("online", sync)
    window.addEventListener("offline", sync)
    return () => {
      window.removeEventListener("online", sync)
      window.removeEventListener("offline", sync)
    }
  }, [])

  const savePreference = async (patch: Partial<Preferences>) => {
    try {
      await updatePreferences(patch)
      setError((current) =>
        current === "settings.error.saveFailed" ? null : current,
      )
    } catch {
      setError("settings.error.saveFailed")
    }
  }

  const clearTransientData = () => {
    clearTransient()
    toast.success(t("settings.toast.plaintextCleared"))
  }

  const performTypedDelete = async () => {
    if (!typedAction || deleteConfirmation !== DELETE_ALL_CONFIRMATION) return
    setWorking(true)
    try {
      if (typedAction === "keys") {
        await Promise.all([clearAllKeys(), clearAllIdentities()])
        await refreshKeys()
        toast.success(t("settings.toast.keysCleared"))
      } else {
        // Publish the terminal boot state BEFORE the coordinator engages its
        // one-way barrier: the confirmation dialog closes on action, so the
        // settings page would otherwise stay interactive over dead storage.
        const controller = getDefaultBootController()
        controller.beginUserRequestedReset()
        const report = await performUserRequestedReset({
          resetChurnMb: preferences.resetChurnMb,
          resetTransient: clearTransient,
        })
        if (report.ok) {
          reloadApplication()
          return
        }
        // The coordinator engaged the one-way barrier before failing, so every
        // storage-backed surface is dead. Publish the terminal state instead of
        // returning to a settings page whose controls would all throw.
        controller.reportResetFailure(report.failedSteps)
        return
      }
      setTypedAction(null)
      setDeleteConfirmation("")
    } catch {
      // A throw from the full reset happens after the barrier is engaged, so it
      // is terminal too; only the keys-only arm can recover into the page.
      if (typedAction === "reset") {
        getDefaultBootController().reportResetFailure(["reset"])
        return
      }
      setError("settings.error.deleteFailed")
    } finally {
      setWorking(false)
    }
  }

  const saveIntegerPreference = (
    key: "transferTimeoutMinutes" | "resetChurnMb",
    raw: string,
    minimum: number,
    maximum: number,
  ) => {
    const value = Number(raw)
    if (
      Number.isSafeInteger(value) &&
      value >= minimum &&
      value <= maximum
    ) {
      void savePreference({ [key]: value })
    }
  }

  const armMaintenance = async () => {
    if (
      navigatorOnline ||
      maintenanceConfirmation !== KEEP_KEYS_CONFIRMATION ||
      !maintenanceAcknowledged
    ) {
      return
    }
    setWorking(true)
    setError(null)
    try {
      await armMaintenanceToken()
      await maintenanceToken.refresh()
      setMaintenanceOpen(false)
      setMaintenanceConfirmation("")
      setMaintenanceAcknowledged(false)
      toast.success(t("settings.toast.maintenanceArmed"))
    } catch {
      setError("settings.error.maintenanceFailed")
    } finally {
      setWorking(false)
    }
  }

  const disarmMaintenance = async () => {
    setWorking(true)
    setError(null)
    try {
      await disarmMaintenanceToken()
      await maintenanceToken.refresh()
    } catch {
      setError("settings.error.maintenanceDisarmFailed")
    } finally {
      setWorking(false)
    }
  }

  const standalone = isStandalone()

  return (
    <section className="mx-auto w-full max-w-md space-y-6 px-4 py-6" aria-busy={working}>
      <h2 className="text-[1.375rem] font-bold tracking-tight">{t("settings.title")}</h2>

      {(error || preferencesError || pwa.error) && (
        <Alert variant="destructive" role="alert">
          <AlertCircle aria-hidden="true" className="size-4" />
          <AlertTitle>{t("common.operationFailed")}</AlertTitle>
          <AlertDescription>
            {t(error ?? preferencesError ?? pwa.error ?? "settings.error.saveFailed")}
          </AlertDescription>
        </Alert>
      )}

      <SettingsCard title={t("settings.card.display")}>
        <SettingField label={t("language.field")} htmlFor="language-select">
          <LanguageSelect id="language-select" className="w-full" />
        </SettingField>
        <SettingField label={t("settings.field.theme")} htmlFor="theme-select">
          <Select value={theme} onValueChange={(value) => setTheme(value as Theme)}>
            <SelectTrigger id="theme-select" className="h-11 text-base">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="system">{t("settings.theme.system")}</SelectItem>
              <SelectItem value="light">{t("settings.theme.light")}</SelectItem>
              <SelectItem value="dark">{t("settings.theme.dark")}</SelectItem>
            </SelectContent>
          </Select>
        </SettingField>
      </SettingsCard>

      <SettingsCard title={t("settings.card.defaults")}>
        <SettingField
          label={t("settings.field.defaultAlgorithm")}
          htmlFor="default-algorithm"
        >
          <Select
            value={preferences.defaultAlgorithm}
            disabled={preferencesLoading}
            onValueChange={(value) =>
              void savePreference({ defaultAlgorithm: value as UiAlgorithm })
            }
          >
            <SelectTrigger id="default-algorithm" className="h-11 text-base">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="A256GCM">{t("algorithm.A256GCM")}</SelectItem>
              <SelectItem
                value="MLKEM1024_HQC256_SLHDSA256F_A256GCM"
                disabled={pqBlocked}
              >
                {t("algorithm.MLKEM1024_HQC256_SLHDSA256F_A256GCM")}
              </SelectItem>
            </SelectContent>
          </Select>
        </SettingField>
        {pqBlocked && <WebAssemblyRequiredNotice />}
      </SettingsCard>

      <SettingsCard title={t("settings.card.pqMessage")}>
        <SettingField
          label={t("settings.field.transferTimeout", {
            min: TRANSFER_TIMEOUT_MINUTES_MIN,
            max: TRANSFER_TIMEOUT_MINUTES_MAX,
          })}
          htmlFor="transfer-timeout"
        >
          <Input
            id="transfer-timeout"
            type="number"
            min={TRANSFER_TIMEOUT_MINUTES_MIN}
            max={TRANSFER_TIMEOUT_MINUTES_MAX}
            value={preferences.transferTimeoutMinutes}
            onChange={(event) =>
              saveIntegerPreference(
                "transferTimeoutMinutes",
                event.target.value,
                TRANSFER_TIMEOUT_MINUTES_MIN,
                TRANSFER_TIMEOUT_MINUTES_MAX,
              )
            }
          />
        </SettingField>
        <p className="text-xs text-muted-foreground">{t("settings.frameEc.hint")}</p>
      </SettingsCard>

      <SettingsCard title={t("settings.card.plaintext")}>
        <div className="flex min-h-11 items-center justify-between gap-4">
          <Label htmlFor="clear-after-encrypt" className="leading-relaxed">
            {t("settings.autoClearAfterEncrypt.label")}
          </Label>
          <Switch
            id="clear-after-encrypt"
            checked={preferences.autoClearPlaintextAfterEncrypt}
            onCheckedChange={(checked) =>
              void savePreference({ autoClearPlaintextAfterEncrypt: checked })
            }
            aria-label={t("settings.autoClearAfterEncrypt.label")}
          />
        </div>
        <div className="flex min-h-11 items-center justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="background-clear" className="leading-relaxed">
              {t("settings.backgroundClear.label")}
            </Label>
            <p
              id="background-clear-description"
              className="text-xs leading-relaxed text-muted-foreground"
            >
              {t("settings.backgroundClear.desc", {
                normalSeconds: env.autoClearSeconds,
                fallbackSeconds: env.autoClearFallbackSeconds,
              })}
            </p>
          </div>
          <Switch
            id="background-clear"
            checked={preferences.backgroundClearEnabled}
            onCheckedChange={(checked) =>
              void savePreference({ backgroundClearEnabled: checked })
            }
            aria-label={t("settings.backgroundClear.label")}
            aria-describedby="background-clear-description"
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          className="h-11 w-full cursor-pointer focus-visible:ring-2"
          onClick={clearTransientData}
        >
          <Eraser aria-hidden="true" />
          {t("settings.clearAllPlaintext")}
        </Button>
      </SettingsCard>

      <SettingsCard title={t("settings.card.onlineProtection")}>
        <div className="flex min-h-11 items-center justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="wipe-on-online">{t("settings.wipeOnOnline.label")}</Label>
            <p className="text-xs text-muted-foreground">
              {t("settings.wipeOnOnline.hint")}
            </p>
          </div>
          <Switch
            id="wipe-on-online"
            aria-label={t("settings.wipeOnOnline.label")}
            checked={preferences.wipeOnOnline}
            onCheckedChange={(checked) => {
              if (checked) {
                void savePreference({ wipeOnOnline: true })
              } else {
                setWipeOffConfirmation("")
                setWipeOffAcknowledged(false)
                setWipeOffOpen(true)
              }
            }}
          />
        </div>
        {!preferences.wipeOnOnline && (
          <Alert variant="destructive" role="alert">
            <TriangleAlert aria-hidden="true" className="size-4" />
            <AlertTitle>{t("settings.wipeOnOnline.offTitle")}</AlertTitle>
            <AlertDescription>{t("settings.wipeOnOnline.offBody")}</AlertDescription>
          </Alert>
        )}
        <p role="status" className="text-sm">
          {t(
            maintenanceToken.readFailed || maintenanceToken.armed === null
              ? "settings.maintenance.unknownStatus"
              : maintenanceToken.armed
                ? "settings.maintenance.armedStatus"
                : "settings.maintenance.unarmedStatus",
          )}
        </p>
        {maintenanceToken.armed !== false && (
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full"
            disabled={working}
            onClick={() => void disarmMaintenance()}
          >
            {t("settings.maintenance.disarm")}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full"
          disabled={working || navigatorOnline}
          onClick={() => {
            setMaintenanceConfirmation("")
            setMaintenanceAcknowledged(false)
            setMaintenanceOpen(true)
          }}
        >
          {t("settings.maintenance.button")}
        </Button>
        <p className="text-xs text-muted-foreground">{t("settings.maintenance.hint")}</p>
        {navigatorOnline && (
          <p className="text-xs text-destructive">
            {t("settings.maintenance.onlineDisabled")}
          </p>
        )}
      </SettingsCard>

      <Card>
        <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
          <CardHeader className="p-4 pb-3">
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                className="h-11 w-full justify-between px-0"
              >
                {t("settings.advanced.title")}
                <ChevronDown
                  aria-hidden="true"
                  className={advancedOpen ? "rotate-180" : ""}
                />
              </Button>
            </CollapsibleTrigger>
          </CardHeader>
          <CollapsibleContent>
            <CardContent className="space-y-3 p-4 pt-0">
              <SettingField
                label={t("settings.advanced.field", {
                  min: RESET_CHURN_MB_MIN,
                  max: RESET_CHURN_MB_MAX,
                })}
                htmlFor="reset-churn"
              >
                <Input
                  id="reset-churn"
                  type="number"
                  min={RESET_CHURN_MB_MIN}
                  max={RESET_CHURN_MB_MAX}
                  value={preferences.resetChurnMb}
                  onChange={(event) =>
                    saveIntegerPreference(
                      "resetChurnMb",
                      event.target.value,
                      RESET_CHURN_MB_MIN,
                      RESET_CHURN_MB_MAX,
                    )
                  }
                />
              </SettingField>
              <Alert variant="destructive">
                <AlertDescription>{t("settings.resetChurn.warning")}</AlertDescription>
              </Alert>
            </CardContent>
          </CollapsibleContent>
        </Collapsible>
      </Card>

      <Card className="border-destructive/60">
        <CardHeader className="p-4 pb-3">
          <CardTitle className="flex items-center gap-2 text-base text-destructive">
            <TriangleAlert aria-hidden="true" className="size-5" />
            {t("settings.dataDeletion.title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 p-4 pt-0">
          <Button
            type="button"
            variant="destructive"
            className="h-11 w-full cursor-pointer justify-start focus-visible:ring-2"
            onClick={() => {
              setTypedAction("keys")
              setDeleteConfirmation("")
            }}
          >
            <Trash2 aria-hidden="true" />
            {t("settings.deleteAllKeys")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            className="h-11 w-full cursor-pointer justify-start focus-visible:ring-2"
            onClick={() => {
              setTypedAction("reset")
              setDeleteConfirmation("")
            }}
          >
            <Database aria-hidden="true" />
            {t("settings.resetAllData")}
          </Button>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("settings.dataDeletion.note")}
          </p>
        </CardContent>
      </Card>

      <SettingsCard title={t("settings.card.pwaInfo")}>
        <InfoRow
          label={t("pwa.installState.label")}
          value={
            standalone ? t("pwa.installState.installed") : t("settings.pwa.browserView")
          }
        />
        <InfoRow
          label={t("pwa.offlineReady.label")}
          value={
            pwa.offlineReady
              ? t("pwa.offlineReady.ready")
              : t("pwa.offlineReady.preparing")
          }
        />
        {!features.serviceWorker && (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" className="size-4" />
            <AlertDescription>{t("settings.sw.unavailable")}</AlertDescription>
          </Alert>
        )}
        <p className="text-sm leading-relaxed text-muted-foreground">
          {t("settings.pwa.noUpdatePolicy")}
        </p>
        <div className="grid grid-cols-1 gap-3 rounded-lg border p-3 text-sm sm:grid-cols-2">
          <InfoRow label={t("settings.info.version")} value={__APP_VERSION__} mono />
          <InfoRow
            label={t("settings.info.build")}
            value={env.buildSha}
            mono
          />
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("settings.pwa.offlineReadyNote")}
        </p>
      </SettingsCard>

      <SettingsCard title={t("settings.card.featureDetect")}>
        <FeatureRow label="Web Crypto" supported={features.webCrypto} />
        <FeatureRow label="IndexedDB" supported={features.indexedDb} />
        <FeatureRow label={t("feature.camera")} supported={features.camera} />
        <FeatureRow label="Service Worker" supported={features.serviceWorker} />
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("settings.featureDetect.note")}
        </p>
      </SettingsCard>

      <Card>
        <Collapsible open={securityOpen} onOpenChange={setSecurityOpen}>
          <CardHeader className="p-4 pb-3">
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                className="h-11 w-full cursor-pointer justify-between px-0 text-base font-semibold focus-visible:ring-2"
              >
                <span className="flex items-center gap-2">
                  <ShieldAlert aria-hidden="true" className="size-5" />
                  {t("settings.security.title")}
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className={
                    securityOpen
                      ? "rotate-180 transition-transform"
                      : "transition-transform"
                  }
                />
              </Button>
            </CollapsibleTrigger>
          </CardHeader>
          <CollapsibleContent>
            <CardContent className="space-y-4 p-4 pt-0 text-sm leading-relaxed">
              <p className="font-medium">{t("settings.security.scope")}</p>
              <div>
                <p className="font-medium">{t("settings.security.outOfScope.heading")}</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                  <li>{t("settings.security.outOfScope.1")}</li>
                  <li>{t("settings.security.outOfScope.2")}</li>
                  <li>{t("settings.security.outOfScope.3")}</li>
                  <li>{t("settings.security.outOfScope.4")}</li>
                  <li>{t("settings.security.outOfScope.5")}</li>
                  <li>{t("settings.security.outOfScope.6")}</li>
                  <li>{t("settings.security.outOfScope.7")}</li>
                </ul>
              </div>
              <p>{t("settings.security.offlineDisplayNote")}</p>
              <p>{t("settings.security.inputHintsNote")}</p>
              <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                <li>{t("settings.security.caveat.1")}</li>
                <li>{t("settings.security.caveat.2")}</li>
                <li>{t("settings.security.caveat.3")}</li>
                <li>{t("settings.security.caveat.4")}</li>
              </ul>
              <p>{t("settings.security.wipeOnOnlineNote")}</p>
            </CardContent>
          </CollapsibleContent>
        </Collapsible>
      </Card>

      <AlertDialog
        open={wipeOffOpen}
        onOpenChange={(open) => {
          setWipeOffOpen(open)
          if (!open) {
            setWipeOffConfirmation("")
            setWipeOffAcknowledged(false)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.wipeOff.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.wipeOff.body")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="wipe-off-confirmation">
                {t("settings.confirmationLabel")}
              </Label>
              <Input
                id="wipe-off-confirmation"
                value={wipeOffConfirmation}
                onChange={(event) => setWipeOffConfirmation(event.target.value)}
                autoComplete="off"
                placeholder={DISABLE_WIPE_CONFIRMATION}
              />
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id="wipe-off-ack"
                checked={wipeOffAcknowledged}
                onCheckedChange={(checked) =>
                  setWipeOffAcknowledged(checked === true)
                }
              />
              <Label htmlFor="wipe-off-ack">
                {t("settings.wipeOff.acknowledge")}
              </Label>
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("settings.wipeOff.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={
                wipeOffConfirmation !== DISABLE_WIPE_CONFIRMATION ||
                !wipeOffAcknowledged
              }
              onClick={() => {
                if (
                  wipeOffConfirmation !== DISABLE_WIPE_CONFIRMATION ||
                  !wipeOffAcknowledged
                ) {
                  return
                }
                void savePreference({ wipeOnOnline: false })
                setWipeOffOpen(false)
                setWipeOffConfirmation("")
                setWipeOffAcknowledged(false)
              }}
            >
              {t("settings.wipeOff.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={maintenanceOpen}
        onOpenChange={(open) => {
          if (!open) {
            setMaintenanceOpen(false)
            setMaintenanceConfirmation("")
            setMaintenanceAcknowledged(false)
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.maintenance.button")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.maintenance.dialogDesc")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="maintenance-confirmation">
                {t("settings.confirmationLabel")}
              </Label>
              <Input
                id="maintenance-confirmation"
                value={maintenanceConfirmation}
                onChange={(event) => setMaintenanceConfirmation(event.target.value)}
                autoComplete="off"
                placeholder={KEEP_KEYS_CONFIRMATION}
              />
            </div>
            <div className="flex items-start gap-2">
              <Checkbox
                id="maintenance-ack"
                checked={maintenanceAcknowledged}
                onCheckedChange={(checked) =>
                  setMaintenanceAcknowledged(checked === true)
                }
              />
              <Label htmlFor="maintenance-ack">
                {t("settings.maintenance.ackLabel")}
              </Label>
            </div>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={
                working ||
                navigatorOnline ||
                maintenanceConfirmation !== KEEP_KEYS_CONFIRMATION ||
                !maintenanceAcknowledged
              }
              onClick={() => void armMaintenance()}
            >
              {t("settings.maintenance.armButton")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={typedAction !== null}
        onOpenChange={(open) => {
          if (!open) {
            setTypedAction(null)
            setDeleteConfirmation("")
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {typedAction === "keys"
                ? t("settings.deleteAllKeys")
                : t("settings.resetAllData")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {typedAction === "keys"
                ? t("settings.delete.desc.keys")
                : t("settings.delete.desc.reset")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2">
            <Label htmlFor="delete-confirmation">{t("settings.confirmationLabel")}</Label>
            <Input
              id="delete-confirmation"
              value={deleteConfirmation}
              onChange={(event) => setDeleteConfirmation(event.target.value)}
              className="h-11 text-base focus-visible:ring-2"
              autoComplete="off"
              placeholder={DELETE_ALL_CONFIRMATION}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleteConfirmation !== DELETE_ALL_CONFIRMATION || working}
              onClick={() => void performTypedDelete()}
            >
              {working ? t("settings.delete.working") : t("settings.delete.execute")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

function SettingsCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader className="p-4 pb-3">
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 p-4 pt-0">{children}</CardContent>
    </Card>
  )
}

function SettingField({
  label,
  htmlFor,
  children,
}: {
  label: string
  htmlFor: string
  children: React.ReactNode
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  )
}

function InfoRow({
  label,
  value,
  mono = false,
}: {
  label: string
  value: string
  mono?: boolean
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 text-sm">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className={mono ? "min-w-0 break-all font-mono text-xs" : "font-medium"}>
        {value}
      </span>
    </div>
  )
}

function FeatureRow({ label, supported }: { label: string; supported: boolean }) {
  const { t } = useI18n()
  return (
    <div className="flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm">
      {supported ? (
        <CheckCircle2 aria-hidden="true" className="size-4 text-success" />
      ) : (
        <XCircle aria-hidden="true" className="size-4 text-destructive" />
      )}
      <span>{label}</span>
      <span className="ml-auto text-muted-foreground">
        {supported
          ? t("common.supported.yes")
          : t("common.featureUnavailable", { feature: label })}
      </span>
    </div>
  )
}
