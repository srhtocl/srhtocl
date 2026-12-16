/**
 * @file post-vault.js
 * @description Gönderi metinlerinin cihaz tarafında şifrelenmesi.
 *
 * - Metinler rastgele üretilen bir veri anahtarıyla (AES-GCM 256) şifrelenir.
 * - Veri anahtarı, giriş şifresinden PBKDF2-SHA256 ile türetilen anahtarla
 *   sarılmış (wrapKey) olarak Firestore'da tutulur. Açık veri anahtarı
 *   sunucuya hiç gönderilmez. Şifre değişikliği yalnızca kilidi yeniler;
 *   metinler yeniden şifrelenmez (bkz. prepareVaultRewrap).
 * - Açılan veri anahtarı dışa aktarılamaz (extractable: false) bir CryptoKey
 *   olarak IndexedDB'de, kullanıcının uid'sine bağlı saklanır; çıkışta silinir.
 * - Kurtarma yolu yoktur: kilidi açan şifre olmadan metinler çözülemez.
 */

import {
    doc,
    getDoc,
    getDocFromServer,
    getDocs,
    query,
    where,
    limit,
    writeBatch,
    runTransaction,
    deleteField,
    serverTimestamp,
} from "firebase/firestore";
import { auth, db, postCollectionRef } from "./firebase";

const VAULT_VERSION = 1;
const PBKDF2_ITERATIONS = 600000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_ID_BYTES = 9;
const BATCH_LIMIT = 400;

/** Şifreli metnin tutulduğu alan; açık metin alanı `content` yazımda kaldırılır. */
const ENCRYPTED_FIELD = "content_enc";

// post/{document=**} kuralı kapsamında (yalnızca admin). Üst doküman (_vault)
// hiç oluşturulmadığı için post koleksiyonu sorgularında görünmez.
const vaultRef = doc(db, "post", "_vault", "keys", "main");

const IDB_NAME = "srhtocl-vault";
const IDB_STORE = "keys";
const IDB_RECORD = "post-key";

export class VaultError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "VaultError";
        this.code = code;
    }
}

// --- Kodlama yardımcıları ---

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const randomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

const toBase64 = (bytes) => {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
};

const fromBase64 = (value) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

// --- Ortam kontrolü ---

/** crypto.subtle yalnızca güvenli bağlamda (https / localhost) tanımlıdır. */
export const isVaultSupported = () =>
    typeof window !== "undefined" &&
    window.isSecureContext === true &&
    Boolean(globalThis.crypto?.subtle) &&
    typeof indexedDB !== "undefined";

const assertSupported = () => {
    if (!isVaultSupported()) {
        throw new VaultError("UNSUPPORTED", "Şifreleme için güvenli bağlantı (https) gerekiyor.");
    }
};

const requireUid = () => {
    const uid = auth.currentUser?.uid;
    if (!uid) throw new VaultError("SIGNED_OUT", "Oturum açık değil.");
    return uid;
};

// --- IndexedDB anahtar deposu ---

const openKeyStore = () =>
    new Promise((resolve, reject) => {
        const request = indexedDB.open(IDB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });

const runKeyStore = async (mode, operation) => {
    const database = await openKeyStore();
    try {
        return await new Promise((resolve, reject) => {
            const transaction = database.transaction(IDB_STORE, mode);
            const request = operation(transaction.objectStore(IDB_STORE));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error);
        });
    } finally {
        database.close();
    }
};

const readStoredKey = () => runKeyStore("readonly", (store) => store.get(IDB_RECORD));
const writeStoredKey = (record) => runKeyStore("readwrite", (store) => store.put(record, IDB_RECORD));
const clearStoredKey = () => runKeyStore("readwrite", (store) => store.delete(IDB_RECORD));

// --- Oturum içi anahtar ---

/** { uid, keyId, key } — bellekteki açık (dışa aktarılamaz) veri anahtarı. */
let session = null;

const loadStoredSession = async (uid, keyId) => {
    try {
        const stored = await readStoredKey();
        if (stored?.key && stored.uid === uid && (!keyId || stored.keyId === keyId)) {
            session = { uid, keyId: stored.keyId, key: stored.key };
            return session.key;
        }
    } catch (error) {
        console.error("Vault: stored key read failed:", error);
    }
    return null;
};

/** Bu cihazda açılmış veri anahtarını döndürür; yoksa null. */
export async function getVaultKey() {
    const uid = auth.currentUser?.uid;
    if (!uid || !isVaultSupported()) return null;
    if (session?.uid === uid) return session.key;
    return loadStoredSession(uid);
}

/** Bellekteki ve IndexedDB'deki anahtarı siler. */
export async function forgetVaultKey() {
    session = null;
    if (typeof indexedDB === "undefined") return;
    try {
        await clearStoredKey();
    } catch (error) {
        console.error("Vault: stored key clear failed:", error);
    }
}

// --- Anahtar türetme ve sarma ---

const deriveWrappingKey = async (password, salt, iterations) => {
    const baseKey = await crypto.subtle.importKey(
        "raw",
        encoder.encode(password.normalize("NFC")),
        "PBKDF2",
        false,
        ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
        baseKey,
        { name: "AES-GCM", length: 256 },
        false,
        ["wrapKey", "unwrapKey"]
    );
};

/** Veri anahtarını şifreyle kilitler: { iterations, salt, iv, wrappedKey } */
const wrapDataKey = async (dataKey, password) => {
    const salt = randomBytes(SALT_BYTES);
    const iv = randomBytes(IV_BYTES);
    const wrappingKey = await deriveWrappingKey(password, salt, PBKDF2_ITERATIONS);
    const wrappedKey = new Uint8Array(
        await crypto.subtle.wrapKey("raw", dataKey, wrappingKey, { name: "AES-GCM", iv })
    );
    return {
        iterations: PBKDF2_ITERATIONS,
        salt: toBase64(salt),
        iv: toBase64(iv),
        wrappedKey: toBase64(wrappedKey),
    };
};

/** Yanlış şifrede AES-GCM doğrulaması başarısız olur → null. */
const tryUnwrap = async (wrap, password, extractable) => {
    if (!wrap?.wrappedKey) return null;
    try {
        const wrappingKey = await deriveWrappingKey(password, fromBase64(wrap.salt), wrap.iterations);
        return await crypto.subtle.unwrapKey(
            "raw",
            fromBase64(wrap.wrappedKey),
            wrappingKey,
            { name: "AES-GCM", iv: fromBase64(wrap.iv) },
            { name: "AES-GCM" },
            extractable,
            ["encrypt", "decrypt"]
        );
    } catch (_error) {
        return null;
    }
};

const mainWrap = (vault) => ({
    iterations: vault.iterations,
    salt: vault.salt,
    iv: vault.iv,
    wrappedKey: vault.wrappedKey,
});

/**
 * Kasa kaydı bir ana kilit ve şifre değişikliği sürerken bir bekleyen kilit
 * (pending) taşıyabilir; şifreyle açılan ilkini döndürür.
 */
const openVaultRecord = async (vault, password, extractable) => {
    const key = await tryUnwrap(mainWrap(vault), password, extractable);
    if (key) return { key, viaPending: false };
    const pendingKey = await tryUnwrap(vault.pending, password, extractable);
    return pendingKey ? { key: pendingKey, viaPending: true } : null;
};

/** Bekleyen kilidi ana kilit yapar; kayıttaki bekleyen kilit değişmişse dokunmaz. */
const promotePending = (expected) =>
    runTransaction(db, async (transaction) => {
        const current = await transaction.get(vaultRef);
        const pending = current.exists() ? current.data().pending : null;
        if (!pending || pending.wrappedKey !== expected.wrappedKey) return;
        transaction.update(vaultRef, { ...pending, pending: deleteField(), updatedAt: serverTimestamp() });
    });

// --- Kasa durumu, kurulum ve kilit açma ---

/**
 * @returns {Promise<'unsupported'|'setup'|'orphaned'|'locked'|'unlocked'>}
 * orphaned: şifreli gönderi var ama kasa kaydı yok. Bu durumda yeni kasa
 * kurulmaz (farklı anahtarlar karışırdı) ve cihazdaki anahtar silinmez.
 */
export async function getVaultStatus() {
    if (!isVaultSupported()) return "unsupported";
    const uid = requireUid();

    const snapshot = await getDoc(vaultRef);
    if (!snapshot.exists()) {
        session = null;
        const encrypted = await getDocs(
            query(postCollectionRef, where(`${ENCRYPTED_FIELD}.v`, "==", VAULT_VERSION), limit(1))
        );
        return encrypted.docs.length > 0 ? "orphaned" : "setup";
    }

    const { keyId } = snapshot.data();
    if (session?.uid === uid && session.keyId === keyId) return "unlocked";
    session = null;
    return (await loadStoredSession(uid, keyId)) ? "unlocked" : "locked";
}

/**
 * Kasayı şifreyle açar ve anahtarı bu cihazda saklar.
 * Bekleyen kilitle açılırsa (yarım kalmış şifre değişikliği) o kilit ana kilit yapılır.
 */
export async function unlockVault(password, { fromServer = false } = {}) {
    assertSupported();
    const uid = requireUid();

    const snapshot = await (fromServer ? getDocFromServer(vaultRef) : getDoc(vaultRef));
    if (!snapshot.exists()) throw new VaultError("NOT_SET_UP", "Gönderi şifrelemesi henüz başlatılmamış.");

    const vault = snapshot.data();
    const opened = await openVaultRecord(vault, password, false);
    if (!opened) throw new VaultError("WRONG_PASSWORD", "Şifre gönderi anahtarını açmadı.");

    if (opened.viaPending) {
        promotePending(vault.pending).catch((error) => console.error("Vault: pending promote failed:", error));
    }

    session = { uid, keyId: vault.keyId, key: opened.key };
    try {
        await writeStoredKey({ uid, keyId: vault.keyId, key: opened.key });
    } catch (error) {
        console.error("Vault: stored key write failed:", error);
    }
    return opened.key;
}

/** Girişte kasayı giriş şifresiyle açmayı dener; kasa yoksa veya açılmazsa sessizce geçer. */
export async function unlockVaultOnLogin(password) {
    if (!isVaultSupported()) return false;
    try {
        await unlockVault(password);
        return true;
    } catch (error) {
        if (!["NOT_SET_UP", "WRONG_PASSWORD"].includes(error.code)) {
            console.error("Vault: unlock on login failed:", error);
        }
        return false;
    }
}

/**
 * Yeni kasa oluşturur. Var olan kasanın üzerine yazmaz (transaction ile kontrol);
 * aksi halde eski anahtarla şifrelenmiş metinler kalıcı olarak okunamazdı.
 */
export async function createVault(password) {
    assertSupported();
    requireUid();
    if (!password) throw new VaultError("EMPTY_PASSWORD", "Şifre boş olamaz.");

    const dataKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, [
        "encrypt",
        "decrypt",
    ]);

    const record = {
        v: VAULT_VERSION,
        kdf: "PBKDF2-SHA256",
        ...(await wrapDataKey(dataKey, password)),
        keyId: toBase64(randomBytes(KEY_ID_BYTES)),
        createdAt: serverTimestamp(),
    };

    await runTransaction(db, async (transaction) => {
        const existing = await transaction.get(vaultRef);
        if (existing.exists()) {
            throw new VaultError("ALREADY_EXISTS", "Gönderi şifrelemesi zaten başlatılmış.");
        }
        transaction.set(vaultRef, record);
    });

    // Sunucuya yazılan kaydın aynı şifreyle açılabildiği doğrulanmadan
    // hiçbir metin şifrelenmez.
    await unlockVault(password, { fromServer: true });
}

/**
 * Şifre değişikliğinin kasa tarafı, iki adımda: yeni kilit önce bekleyen kilit
 * olarak eklenir; giriş şifresi güncellenince commit() ile ana kilit olur,
 * güncelleme başarısız olursa rollback() ile silinir. Her adımda kayıt, bilinen
 * şifrelerden biriyle açılabilir kalır. Veri anahtarı ve keyId değişmez.
 * @returns {Promise<null | { commit: () => Promise<void>, rollback: () => Promise<void> }>}
 *          Kasa yoksa null.
 */
export async function prepareVaultRewrap(oldPassword, newPassword) {
    requireUid();
    const snapshot = await getDocFromServer(vaultRef);
    if (!snapshot.exists()) return null;
    assertSupported();

    const vault = snapshot.data();
    const opened = await openVaultRecord(vault, oldPassword, true);
    if (!opened) throw new VaultError("WRONG_PASSWORD", "Gönderi anahtarı bu şifreyle açılmadı.");

    const pending = await wrapDataKey(opened.key, newPassword);
    const reopened = await tryUnwrap(pending, newPassword, false);
    const probe = await encryptText(opened.key, vault.keyId);
    if (!reopened || (await decryptText(reopened, probe)) !== vault.keyId) {
        throw new Error("Vault: rewrap check failed");
    }

    await runTransaction(db, async (transaction) => {
        const current = await transaction.get(vaultRef);
        if (!current.exists() || current.data().keyId !== vault.keyId) {
            throw new VaultError("CHANGED", "Gönderi anahtarı kaydı değişti; tekrar dene.");
        }
        transaction.update(vaultRef, { pending });
    });

    return {
        commit: () => promotePending(pending),
        rollback: () =>
            runTransaction(db, async (transaction) => {
                const current = await transaction.get(vaultRef);
                if (current.exists() && current.data().pending?.wrappedKey === pending.wrappedKey) {
                    transaction.update(vaultRef, { pending: deleteField() });
                }
            }),
    };
}

// --- Metin şifreleme ---

const encryptText = async (key, text) => {
    const iv = randomBytes(IV_BYTES);
    const cipherText = new Uint8Array(
        await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(text))
    );
    return { v: VAULT_VERSION, iv: toBase64(iv), ct: toBase64(cipherText) };
};

const decryptText = async (key, payload) => {
    const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: fromBase64(payload.iv) },
        key,
        fromBase64(payload.ct)
    );
    return decoder.decode(plain);
};

/**
 * Yazılacak gönderi verisindeki `content` alanını şifreli alana taşır.
 * Kasa kurulmuşsa ve bu cihazda anahtar yoksa yazımı reddeder (LOCKED);
 * kasa hiç kurulmamışsa veri olduğu gibi döner (kurulumda şifrelenir).
 */
export async function sealPostData(data, { isUpdate = false } = {}) {
    if (typeof data?.content !== "string") return data;

    const key = await getVaultKey();
    if (!key) {
        const snapshot = await getDoc(vaultRef);
        if (!snapshot.exists()) return data;
        throw new VaultError("LOCKED", "Gönderi şifresi bu cihazda kilitli.");
    }

    const sealed = { ...data, [ENCRYPTED_FIELD]: await encryptText(key, data.content) };
    if (isUpdate) {
        sealed.content = deleteField();
    } else {
        delete sealed.content;
    }
    return sealed;
}

/**
 * Okunan gönderinin şifreli metnini çözer ve `content` alanına koyar.
 * Çözülemeyen gönderide content boş, contentLocked true olur.
 */
export async function openPostData(post) {
    const payload = post?.[ENCRYPTED_FIELD];
    if (!payload) return post;

    const opened = { ...post };
    delete opened[ENCRYPTED_FIELD];

    const key = await getVaultKey();
    if (key) {
        try {
            opened.content = await decryptText(key, payload);
            return opened;
        } catch (error) {
            console.error("Vault: post decrypt failed:", post.id, error);
        }
    }
    opened.content = "";
    opened.contentLocked = true;
    return opened;
}

/**
 * Hâlâ açık metin içeren gönderileri şifreler. Her metin yazılmadan önce
 * çözülüp karşılaştırılır.
 * @returns {Promise<number>} Şifrelenen gönderi sayısı
 */
export async function encryptPlaintextPosts() {
    const key = await getVaultKey();
    if (!key) throw new VaultError("LOCKED", "Gönderi şifresi bu cihazda kilitli.");

    // Tüm string değerler '' değerine eşit veya büyüktür: yalnızca açık metinli dokümanlar döner.
    const snapshot = await getDocs(query(postCollectionRef, where("content", ">=", "")));

    const pending = [];
    for (const docSnap of snapshot.docs) {
        const { content } = docSnap.data();
        if (typeof content !== "string") continue;
        const payload = await encryptText(key, content);
        if ((await decryptText(key, payload)) !== content) {
            throw new Error(`Vault: round-trip check failed for ${docSnap.id}`);
        }
        pending.push({ ref: docSnap.ref, payload });
    }

    for (let i = 0; i < pending.length; i += BATCH_LIMIT) {
        const batch = writeBatch(db);
        pending.slice(i, i + BATCH_LIMIT).forEach(({ ref, payload }) => {
            batch.update(ref, { [ENCRYPTED_FIELD]: payload, content: deleteField() });
        });
        await batch.commit();
    }

    return pending.length;
}
