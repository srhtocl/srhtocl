import React, { useState } from 'react';
import { getAuth, signInWithEmailAndPassword } from "firebase/auth";
import { useNavigate } from "react-router-dom";
import { useAuth } from '../context/auth-context';
import toast from 'react-hot-toast';
import { unlockVaultOnLogin } from '../services/post-vault';

export default function Login() {

    const [email, setEmail] = useState("");

    const [password, setPassword] = useState("");

    const [busy, setBusy] = useState(false);

    const { setUser } = useAuth();

    const navigate = useNavigate();

    const handleEmailChange = (event) => { setEmail(event.target.value); }

    const handlePasswordChange = (event) => { setPassword(event.target.value); }

    const handleSubmit = async (event) => {

        event.preventDefault();
        if (busy) return;
        setBusy(true);

        const auth = getAuth();

        try {
            const userCredential = await signInWithEmailAndPassword(auth, email, password);

            // set AuthContext
            setUser(userCredential.user);

            // Gönderi anahtarı giriş şifresiyle kilitli: aynı şifreyle bu cihazda açılır
            await unlockVaultOnLogin(password);

            navigate("/");
        } catch (error) {
            console.error("Login error:", error.code);
            toast.error("Giriş başarısız! E-posta veya şifre hatalı.");
            setBusy(false);
        }
    }

    return (
        <div className="flex flex-col w-full h-full overflow-y-auto p-4 items-center justify-center">
            <div className="max-w-md w-full px-6 py-8 bg-white rounded-lg ">
                <form onSubmit={handleSubmit}>
                    <div className="mb-4">
                        <input
                            type="email"
                            id="email"
                            placeholder="Email"
                            className="mt-1 px-4 py-2 w-full border rounded-lg"
                            onChange={handleEmailChange}
                        />
                    </div>
                    <div className="mb-4">
                        <input
                            type="password"
                            id="password"
                            placeholder="Password"
                            className="mt-1 px-4 py-2 w-full border rounded-lg"
                            onChange={handlePasswordChange}
                        />
                    </div>
                    <div className="mb-4">
                        <button type="submit" disabled={busy} className="bg-blue-500 w-full text-white px-4 py-2 rounded-lg hover:bg-blue-600 focus:outline-none focus:ring focus:ring-blue-200 disabled:opacity-60">{busy ? "giriş yapılıyor…" : "giriş yap"}</button>
                    </div>
                </form>
            </div>
        </div>
    );
}
