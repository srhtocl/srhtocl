/**
 * @file password-service.js
 * @description Giriş şifresinin doğrulanması ve değiştirilmesi. Gönderi anahtarı
 * giriş şifresiyle kilitli olduğu için şifre değişikliği iki tarafı birlikte günceller.
 */

import { EmailAuthProvider, reauthenticateWithCredential, updatePassword } from "firebase/auth";
import { auth } from "./firebase";
import { prepareVaultRewrap } from "./post-vault";

export const MIN_PASSWORD_LENGTH = 10;

const AUTH_MESSAGES = {
    "auth/wrong-password": "Mevcut şifre yanlış.",
    "auth/invalid-credential": "Mevcut şifre yanlış.",
    "auth/invalid-login-credentials": "Mevcut şifre yanlış.",
    "auth/too-many-requests": "Çok fazla deneme yapıldı; biraz sonra tekrar dene.",
    "auth/weak-password": "Yeni şifre çok zayıf.",
    "auth/password-does-not-meet-requirements": "Yeni şifre Firebase şifre kurallarına uymuyor.",
    "auth/network-request-failed": "Bağlantı hatası; tekrar dene.",
};

const WRONG_PASSWORD_CODES = ["auth/wrong-password", "auth/invalid-credential", "auth/invalid-login-credentials"];

export const isWrongPasswordError = (error) => WRONG_PASSWORD_CODES.includes(error?.code);

export const describePasswordError = (error) =>
    AUTH_MESSAGES[error?.code] || error?.message || "İşlem başarısız oldu.";

/** Girilen şifrenin oturumdaki hesabın giriş şifresi olduğunu doğrular. */
export async function verifyLoginPassword(password) {
    const user = auth.currentUser;
    if (!user?.email) throw new Error("Oturum açık değil.");
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
}

/**
 * Giriş şifresini ve gönderi anahtarının kilidini birlikte değiştirir.
 * @param {object} params
 * @param {string} params.currentPassword - Mevcut giriş şifresi
 * @param {string} params.newPassword - Yeni şifre
 * @param {string} [params.vaultPassword] - Anahtar mevcut giriş şifresiyle açılmıyorsa
 *        (şifre site dışından değiştirildiyse) anahtarı en son açan şifre
 */
export async function changePassword({ currentPassword, newPassword, vaultPassword }) {
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
        throw new Error(`Yeni şifre en az ${MIN_PASSWORD_LENGTH} karakter olmalı.`);
    }

    await verifyLoginPassword(currentPassword);
    const rewrap = await prepareVaultRewrap(vaultPassword || currentPassword, newPassword);

    try {
        await updatePassword(auth.currentUser, newPassword);
    } catch (error) {
        if (rewrap) {
            await rewrap.rollback().catch((rollbackError) => {
                console.error("Vault: rollback failed:", rollbackError);
            });
        }
        throw error;
    }

    if (rewrap) {
        // Başarısız olursa bekleyen kilit kayıtta kalır; yeni şifreyle ilk açılışta ana kilit yapılır.
        await rewrap.commit().catch((commitError) => {
            console.error("Vault: commit failed:", commitError);
        });
    }
}
