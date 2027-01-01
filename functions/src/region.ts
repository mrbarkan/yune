import { setGlobalOptions } from "firebase-functions/v2";

// São Paulo. Se mudar, ajuste VITE_FIREBASE_REGION no frontend.
export const REGION = "southamerica-east1";

// Teto de instâncias por função: limita a conta num pico ou abuso. Fica aqui porque todo arquivo de função importa
// este módulo antes de definir a função (em index.ts viria tarde demais).
setGlobalOptions({ maxInstances: 10 });
