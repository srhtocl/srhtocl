import React from "react";
import PropTypes from "prop-types";

export const formInputClass =
    "mt-1 px-4 py-2 w-full border border-slate-200 rounded-lg text-slate-800 outline-none focus:border-slate-400";
export const formButtonClass =
    "w-full bg-slate-900 text-white px-4 py-2 rounded-lg font-medium disabled:opacity-40 disabled:cursor-not-allowed";

/** Ortalanmış tek kartlık form yerleşimi (kilit, kurulum ve şifre ekranları). */
export default function FormCard({ children }) {
    return (
        <div className="flex flex-col w-full h-full overflow-y-auto p-4 items-center justify-center bg-slate-50">
            <div className="max-w-md w-full px-6 py-8 bg-white border border-slate-200 rounded-xl shadow-sm font-['Ubuntu']">
                {children}
            </div>
        </div>
    );
}

FormCard.propTypes = {
    children: PropTypes.node,
};
