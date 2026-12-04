import type { Metadata } from "next";
import Link from "next/link";
import { LegalDocument, LegalSection } from "@/components/legal/legal-document";
import { POLICY_VERSION } from "@/server/services/consents";

export const metadata: Metadata = {
  title: "Cookie policy",
  description:
    "I cookie e gli strumenti tecnici usati da Le Palme Pub: solo quelli necessari al servizio, nessuna profilazione.",
  alternates: { canonical: "/cookie" },
};

const COOKIES: [string, string, string][] = [
  [
    "lepalme.session_token",
    "Mantiene l'accesso al tuo account (anche dopo aver chiuso il browser o l'app).",
    "1 anno, rinnovato quando usi il sito",
  ],
  ["lepalme.session_data", "Copia firmata della sessione per rispondere più velocemente.", "5 minuti"],
  [
    "lepalme.recent_orders",
    "Ricorda gli ordini fatti da questo dispositivo per seguirli e collegarli al tuo account.",
    "14 giorni",
  ],
  [
    "lepalme.state, lepalme.oauth_state",
    "Proteggono l'accesso con Google o Apple durante il login.",
    "Pochi minuti",
  ],
];

const STORAGE: [string, string][] = [
  ["lepalme.cart", "Il carrello, così non si perde se ricarichi la pagina o chiudi l'app."],
  ["lepalme.order-prefs", "Consegna o ritiro, indirizzo e orario scelti."],
  ["lepalme.checkout", "I dati inseriti al checkout, per non doverli riscrivere."],
  ["lepalme.cookie-notice", "Ricorda che hai già letto l'avviso sui cookie."],
  [
    "lepalme.kitchen.muted, lepalme.kitchen.open",
    "Solo per il personale: suono attivo o silenziato e ordini aperti sullo schermo della cucina.",
  ],
];

const SESSION: [string, string][] = [
  ["lepalme-intro", "Ricorda che hai già visto l'animazione di apertura, così non si ripete a ogni pagina."],
  ["lepalme-nav", "Le pagine visitate in questa sessione, per far funzionare la freccia «indietro»."],
];

export default function CookiePage() {
  return (
    <LegalDocument
      title="Cookie policy"
      version={POLICY_VERSION}
      intro={
        <p>
          Usiamo esclusivamente cookie e strumenti tecnici, necessari a far funzionare carrello, accesso e
          ordini. Non usiamo cookie di profilazione, pubblicità o statistiche di terze parti: per questo non
          ti chiediamo alcun consenso.
        </p>
      }
    >
      <LegalSection title="Cookie tecnici">
        <table>
          <thead>
            <tr>
              <th>Nome</th>
              <th>A cosa serve</th>
              <th>Durata</th>
            </tr>
          </thead>
          <tbody>
            {COOKIES.map(([name, purpose, duration]) => (
              <tr key={name}>
                <td>
                  <code>{name}</code>
                </td>
                <td>{purpose}</td>
                <td>{duration}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </LegalSection>

      <LegalSection title="Memoria del dispositivo">
        <p>
          Alcune preferenze restano solo sul tuo dispositivo (local storage) e non vengono inviate a nessuno
          finché non effettui un ordine:
        </p>
        <table>
          <tbody>
            {STORAGE.map(([name, purpose]) => (
              <tr key={name}>
                <td>
                  <code>{name}</code>
                </td>
                <td>{purpose}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Quando esci dall&apos;account cancelliamo da questo dispositivo carrello, indirizzo e dati del
          checkout.
        </p>
      </LegalSection>

      <LegalSection title="Memoria di sessione">
        <p>Questi dati durano solo finché la scheda o l&apos;app restano aperte:</p>
        <table>
          <tbody>
            {SESSION.map(([name, purpose]) => (
              <tr key={name}>
                <td>
                  <code>{name}</code>
                </td>
                <td>{purpose}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </LegalSection>

      <LegalSection title="App e funzionamento offline">
        <p>
          Se installi Le Palme Pub sulla schermata Home, il browser conserva una copia dei file dell&apos;app
          (immagini, grafica, codice) per aprirla più in fretta e mostrarti una pagina di cortesia quando sei
          senza connessione. Sono file tecnici: non contengono dati personali.
        </p>
        <p>
          Caratteri tipografici e immagini sono serviti dai nostri server: aprire il sito non comporta
          richieste a servizi di terze parti come Google Fonts.
        </p>
      </LegalSection>

      <LegalSection title="Mappe">
        <p>
          Le mappe sono caricate come immagini dai server del fornitore delle mappe, senza cookie di
          profilazione.
        </p>
      </LegalSection>

      <LegalSection title="Come gestirli">
        <p>
          Puoi cancellare cookie e dati salvati dalle impostazioni del browser: perderai il carrello e
          l&apos;accesso, che potrai rifare in qualsiasi momento. Per il resto valgono le informazioni
          dell&apos;<Link href="/privacy">informativa privacy</Link>.
        </p>
      </LegalSection>
    </LegalDocument>
  );
}
