/** The computer's port for phones, and its secure one two above (backend services/phone.py). */
const PORT = Number(import.meta.env.VITE_PHONE_PORT || 48766) // another only in a build to test beside a running Socrates

/** This page is on a phone, served by the computer's phone port or its secure one. */
export const ON_PHONE = [PORT, PORT + 2].map(String).includes(location.port)
