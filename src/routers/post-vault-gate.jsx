/**
 * @file post-vault-gate.jsx
 * @description Gönderi sayfalarının önündeki kilit katmanı. Kasa yoksa kurulum,
 * bu cihazda anahtar yoksa kilit açma formunu gösterir; açıkken alt rotaları render eder.
 * Kilit açıldıktan sonra açık metin kalmış gönderiler oturum başına bir kez şifrelenir.
 */

import React, { useCallback, useEffect, useState } from "react";
import { Outlet } from "react-router-dom";
import toast from "react-hot-toast";
import { FiLock, FiAlertTriangle } from "react-icons/fi";
import { useAuth } from "../context/auth-context";
import FormCard, { formButtonClass, formInputClass } from "../components/form-card";
import { createVault, encryptPlaintextPosts, getVaultStatus, unlockVault } from "../services/post-vault";
import { describePasswordError, isWrongPasswordError, verifyLoginPassword } from "../services/password-service";

let plaintextSweepDone = false;

const Spinner = () => (
    <div className="flex justify-center items-center w-full h-full">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
    </div>
);

const Title = ({ children }) => (
    <div className="flex items-center gap-2 mb-3 text-slate-800">
        <FiLock size={20} />
        <h2 className="text-lg font-bold">{children}</h2>
    </div>
);

const SetupForm = ({ onDone }) => {
    const [password, setPassword] = useState("");
    const [acknowledged, setAcknowledged] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const canSubmit = password.length > 0 && acknowledged && !busy;

    const handleSubmit = async (event) => {
        event.preventDefault();
        if (!canSubmit) return;
        setBusy(true);
        setError("");
        try {
            await verifyLoginPassword(password);
        } catch (err) {
            setError(isWrongPasswordError(err) ? "Giriş şifresi yanlış." : describePasswordError(err));
            setBusy(false);
            return;
        }
        try {
            await createVault(password);
            onDone();
        } catch (err) {
            console.error("Vault setup failed:", err);
            setError(err.message || "Gönderi şifrelemesi başlatılamadı.");
            setBusy(false);
        }
    };

    return (
        <FormCard>
            <Title>Gönderi şifrelemesini başlat</Title>
            <p className="text-sm text-slate-600 mb-4">
                Gönderilerinin metni giriş şifrenle cihazında şifrelenecek. Giriş yaptığında kilit
                kendiliğinden açılır.
            </p>
            <div className="flex gap-2 p-3 mb-4 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm">
                <FiAlertTriangle size={18} className="shrink-0 mt-0.5" />
                <p>
                    Şifreni yalnızca menüdeki &quot;Şifre Değiştir&quot; ekranından değiştir. Şifre sıfırlama
                    e-postası ya da Firebase konsolu ile değiştirir ve eski şifreni hatırlamazsan gönderilerin
                    kalıcı olarak okunamaz.
                </p>
            </div>
            <form onSubmit={handleSubmit}>
                <input
                    type="password"
                    autoComplete="current-password"
                    placeholder="Giriş şifren"
                    className={`${formInputClass} mb-4`}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={busy}
                />
                <label className="flex items-start gap-2 mb-4 text-sm text-slate-600 cursor-pointer select-none">
                    <input
                        type="checkbox"
                        className="mt-1"
                        checked={acknowledged}
                        onChange={(e) => setAcknowledged(e.target.checked)}
                        disabled={busy}
                    />
                    <span>Şifremi unutursam gönderilerimin geri getirilemeyeceğini anlıyorum.</span>
                </label>
                {error && <p className="mb-3 text-sm text-red-500">{error}</p>}
                <button type="submit" className={formButtonClass} disabled={!canSubmit}>
                    {busy ? "Şifreleniyor…" : "Şifrelemeyi başlat"}
                </button>
            </form>
        </FormCard>
    );
};

const UnlockForm = ({ onDone }) => {
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const handleSubmit = async (event) => {
        event.preventDefault();
        if (!password || busy) return;
        setBusy(true);
        setError("");
        try {
            await unlockVault(password);
            onDone();
        } catch (err) {
            if (err.code === "WRONG_PASSWORD") {
                setError("Bu şifre gönderi anahtarını açmadı. Şifreni bu site dışından değiştirdiysen eski şifreni dene.");
            } else {
                console.error("Vault unlock failed:", err);
                setError(err.message || "Kilit açılamadı.");
            }
            setBusy(false);
        }
    };

    return (
        <FormCard>
            <Title>Gönderiler kilitli</Title>
            <p className="text-sm text-slate-600 mb-4">
                Gönderilerini bu cihazda açmak için giriş şifreni gir. Cihaz bunu hatırlar; çıkış yapınca unutur.
            </p>
            <form onSubmit={handleSubmit}>
                <input
                    type="password"
                    autoComplete="current-password"
                    placeholder="Giriş şifren"
                    className={`${formInputClass} mb-3`}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={busy}
                    autoFocus
                />
                {error && <p className="mb-3 text-sm text-red-500">{error}</p>}
                <button type="submit" className={formButtonClass} disabled={!password || busy}>
                    {busy ? "Açılıyor…" : "Kilidi aç"}
                </button>
            </form>
        </FormCard>
    );
};

export default function PostVaultGate() {
    const { user } = useAuth();
    const uid = user?.uid;
    const [status, setStatus] = useState("checking");

    const loadStatus = useCallback(
        (isCancelled = () => false) =>
            getVaultStatus()
                .then((next) => {
                    if (!isCancelled()) setStatus(next);
                })
                .catch((error) => {
                    console.error("Vault status failed:", error);
                    if (!isCancelled()) setStatus("error");
                }),
        []
    );

    useEffect(() => {
        if (!uid) return undefined;
        let cancelled = false;
        loadStatus(() => cancelled);
        return () => {
            cancelled = true;
        };
    }, [uid, loadStatus]);

    const handleRetry = () => {
        setStatus("checking");
        loadStatus();
    };

    useEffect(() => {
        if (status !== "unlocked" || plaintextSweepDone) return;
        plaintextSweepDone = true;
        encryptPlaintextPosts()
            .then((count) => {
                if (count > 0) toast.success(`${count} gönderi şifrelendi.`);
            })
            .catch((error) => {
                plaintextSweepDone = false;
                console.error("Plaintext post encryption failed:", error);
                toast.error("Bazı gönderiler şifrelenemedi; bir sonraki açılışta tekrar denenecek.");
            });
    }, [status]);

    const handleUnlocked = useCallback(() => setStatus("unlocked"), []);

    switch (status) {
        case "unlocked":
            return <Outlet />;
        case "setup":
            return <SetupForm onDone={handleUnlocked} />;
        case "locked":
            return <UnlockForm onDone={handleUnlocked} />;
        case "unsupported":
            return (
                <FormCard>
                    <p className="text-sm text-slate-600">
                        Şifreli gönderiler için güvenli bağlantı (https) gerekiyor. Siteyi https üzerinden aç.
                    </p>
                </FormCard>
            );
        case "orphaned":
            return (
                <FormCard>
                    <p className="text-sm text-slate-600">
                        Şifreli gönderiler bulundu ama gönderi anahtarı kaydı (post/_vault) yok. Gönderilerin
                        güvenliği için yeni anahtar oluşturulmadı.
                    </p>
                </FormCard>
            );
        case "error":
            return (
                <FormCard>
                    <p className="text-sm text-slate-600 mb-4">Gönderi şifresinin durumu alınamadı.</p>
                    <button type="button" className={formButtonClass} onClick={handleRetry}>
                        Tekrar dene
                    </button>
                </FormCard>
            );
        default:
            return <Spinner />;
    }
}
