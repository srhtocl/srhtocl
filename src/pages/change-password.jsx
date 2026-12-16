import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { FiKey } from "react-icons/fi";
import FormCard, { formButtonClass, formInputClass } from "../components/form-card";
import { MIN_PASSWORD_LENGTH, changePassword, describePasswordError } from "../services/password-service";

export default function ChangePassword() {
    const navigate = useNavigate();
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmation, setConfirmation] = useState("");
    const [vaultPassword, setVaultPassword] = useState("");
    const [needsVaultPassword, setNeedsVaultPassword] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const tooShort = newPassword.length > 0 && newPassword.length < MIN_PASSWORD_LENGTH;
    const mismatch = confirmation.length > 0 && confirmation !== newPassword;
    const sameAsCurrent = newPassword.length > 0 && newPassword === currentPassword;
    const canSubmit =
        currentPassword.length > 0 &&
        newPassword.length >= MIN_PASSWORD_LENGTH &&
        confirmation === newPassword &&
        !sameAsCurrent &&
        (!needsVaultPassword || vaultPassword.length > 0) &&
        !busy;

    const handleSubmit = async (event) => {
        event.preventDefault();
        if (!canSubmit) return;
        setBusy(true);
        setError("");
        try {
            await changePassword({
                currentPassword,
                newPassword,
                vaultPassword: needsVaultPassword ? vaultPassword : undefined,
            });
            toast.success("Şifre değiştirildi.");
            navigate(-1);
        } catch (err) {
            if (err.code === "WRONG_PASSWORD") {
                setError(
                    needsVaultPassword
                        ? "Bu şifre de gönderi anahtarını açmadı."
                        : "Gönderi anahtarı mevcut şifrenle açılmadı. Gönderilerini en son açtığın şifreyi aşağıya gir."
                );
                setNeedsVaultPassword(true);
            } else {
                console.error("Password change failed:", err);
                setError(describePasswordError(err));
            }
            setBusy(false);
        }
    };

    return (
        <FormCard>
            <div className="flex items-center gap-2 mb-3 text-slate-800">
                <FiKey size={20} />
                <h2 className="text-lg font-bold">Şifre Değiştir</h2>
            </div>
            <p className="text-sm text-slate-600 mb-4">
                Giriş şifren ve gönderilerinin kilidi birlikte değişir. Gönderiler yeniden şifrelenmez.
            </p>
            <form onSubmit={handleSubmit}>
                <input
                    type="password"
                    autoComplete="current-password"
                    placeholder="Mevcut şifre"
                    className={`${formInputClass} mb-3`}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    disabled={busy}
                />
                <div className="mb-3">
                    <input
                        type="password"
                        autoComplete="new-password"
                        placeholder={`Yeni şifre (en az ${MIN_PASSWORD_LENGTH} karakter)`}
                        className={formInputClass}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        disabled={busy}
                    />
                    {tooShort && (
                        <p className="mt-1 text-xs text-red-500">En az {MIN_PASSWORD_LENGTH} karakter olmalı.</p>
                    )}
                    {sameAsCurrent && (
                        <p className="mt-1 text-xs text-red-500">Yeni şifre mevcut şifreyle aynı.</p>
                    )}
                </div>
                <div className="mb-4">
                    <input
                        type="password"
                        autoComplete="new-password"
                        placeholder="Yeni şifre tekrar"
                        className={formInputClass}
                        value={confirmation}
                        onChange={(e) => setConfirmation(e.target.value)}
                        disabled={busy}
                    />
                    {mismatch && <p className="mt-1 text-xs text-red-500">Şifreler eşleşmiyor.</p>}
                </div>
                {needsVaultPassword && (
                    <input
                        type="password"
                        autoComplete="off"
                        placeholder="Gönderileri en son açan şifre"
                        className={`${formInputClass} mb-4`}
                        value={vaultPassword}
                        onChange={(e) => setVaultPassword(e.target.value)}
                        disabled={busy}
                    />
                )}
                {error && <p className="mb-3 text-sm text-red-500">{error}</p>}
                <button type="submit" className={formButtonClass} disabled={!canSubmit}>
                    {busy ? "Değiştiriliyor…" : "Şifreyi değiştir"}
                </button>
            </form>
        </FormCard>
    );
}
