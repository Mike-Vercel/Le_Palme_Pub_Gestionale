# Stampa automatica delle comande

Quando la cucina accetta un ordine, Le Palme Pub stampa da solo la comanda su una o più stampanti
del ristorante. La prima stampante supportata è la **Epson TM-T20III** (M267E). Anche le
altre stampanti termiche ESC/POS si possono aggiungere.

## Come funziona

```
 Le Palme Pub (Vercel)                          Ristorante (rete locale)
 ───────────────                          ─────────────────────────────────────────
 ordine accettato                         computer con «Le Palme Stampa»
   └─ lavoro di stampa nel database  ◄──── chiede le comande (HTTPS, solo in uscita)
      (stessa transazione)            ───► riceve i byte ESC/POS della comanda
                                            └─ TCP 9100 ──► Epson TM-T20III
                                            ◄── stato carta/coperchio, conferma di stampa
```

- **Perché serve un computer nel locale.** Vercel non può aprire connessioni verso la rete del
  ristorante, e la TM-T20III non supporta Server Direct Print, la funzione con cui una stampante
  scarica da sola le stampe dal server. Un piccolo servizio locale fa da ponte: si collega lui a
  Le Palme Pub, quindi non serve aprire porte sul router.
- **Comanda sempre creata.** Il lavoro di stampa nasce nella stessa transazione
  dell'accettazione. Se il computer è spento o internet non va, la comanda resta in coda ed esce
  appena il collegamento torna. Dopo 3 ore non esce più: viene segnata «non stampata».
- **Niente doppioni.**
  - Ogni ordine si stampa in automatico una volta sola per stampante: c'è una chiave unica nel
    database.
  - Il servizio locale tiene un registro delle comande già stampate. Se l'esito non arriva a
    Le Palme Pub (per esempio la rete cade dopo la stampa), la comanda non viene ristampata.
- **Stampa immediata.** Il pub non usa orari di apertura nel gestionale (niente ordini online).
  Finché qualcuno usa il gestionale, e per 20 minuti dopo, il servizio resta in attesa e la
  comanda esce in meno di un secondo. Lo stesso succede per 15 minuti dopo una stampa di prova o
  una ristampa. Se nessuno lo usa, il servizio controlla ogni minuto. La sera il computer del
  locale si spegne, e così anche il database può spegnersi.
- **Stato della stampante.** Il servizio chiede alla stampante lo stato in tempo reale (comandi
  DLE EOT): carta finita o quasi, coperchio aperto, errore, irraggiungibile. Senza carta la
  comanda non viene mandata: resta in attesa ed esce da sola, entro pochi secondi da quando
  rimetti il rotolo. In cucina compare l'avviso.
- **Conferma di stampa.** Dopo la comanda il servizio manda il comando `GS ( H` e la stampante
  risponde solo quando la carta è uscita. Le stampanti che non lo supportano lo saltano.

## Codice

| Parte | Dove |
|---|---|
| Documento, impaginazione, tabelle caratteri, driver ESC/POS, elenco modelli | `packages/printing` |
| Coda, rendering, protocollo del servizio locale, gestionale | `apps/web/src/server/services/printing` |
| Aggancio all'accettazione e all'annullamento | `apps/web/src/server/services/orders/commands.ts` |
| API del servizio locale | `POST /api/v1/print-agent/sync` (chiave `Bearer dps_…`) |
| API del gestionale | `/api/v1/admin/printing/*`, `/api/v1/admin/orders/[id]/print` |
| Pagina del gestionale | `/admin/stampanti` |
| Servizio locale (Node.js, nessuna dipendenza) | `apps/web/public/stampa/lepalme-stampa.mjs` |
| Installazione Windows (Node.js portatile + servizio; Windows a 32 bit: Node.js 22, ultima versione a 32 bit) | `apps/web/public/stampa/installa.ps1`, file `.cmd` generato dal gestionale |
| Database | tabelle `print_agents`, `printers`, `print_jobs` (migrazione `20261201090000_printing`) |
| Test | `packages/printing/test`, `.../printing/agent-script.test.ts`, `apps/web/e2e/api/printing.spec.ts` |

### Aggiungere una stampante o un protocollo

- **Altra stampante ESC/POS.** Aggiungi un modello in `packages/printing/src/models.ts`, con
  colonne, tabella caratteri e funzioni supportate (taglierina, stato, conferma).
- **Altro linguaggio** (per esempio StarPRNT o Epson ePOS-Print XML). Scrivi un driver accanto
  a `escpos.ts`, che trasforma lo stesso `TicketDocument` in byte.
- **Altro collegamento.** Aggiungi un trasporto in `printBytes` del servizio locale e alzane la
  `VERSION`. I computer installati si aggiornano da soli: Le Palme Pub annuncia
  `PRINT_AGENT_VERSION` in `agent.ts`, e il test verifica che le due versioni coincidano.
  Le versioni fino alla 1.2.0 non riuscivano ad aggiornarsi (il controllo della copia scaricata
  falliva): Le Palme Pub non propone loro l'aggiornamento e il gestionale chiede di reinstallarle una
  volta («Rinnova chiave» e di nuovo l'installazione; le stampanti restano collegate). Dalla
  1.3.0 l'aggiornamento è automatico, e se non riesce viene ritentato dopo qualche ora.

### Stampante che cambia indirizzo e «Controllo stampanti…» (dalla 1.4.0)

- **Indirizzo cambiato.** Quando una stampante di rete risponde, il servizio legge la sua scheda di
  rete (MAC) dalla tabella degli indirizzi del computer (`arp -a`). La tiene in
  `printers-mac.json` e la manda a Le Palme Pub (`Printer.macAddress`). Se la stampante non risponde
  per 45 secondi, il servizio la cerca:
  - prima nel suo blocco di indirizzi, poi nel resto della rete del locale;
  - apre solo una connessione, senza mandare dati;
  - se trova la stessa scheda a un altro indirizzo, aggiorna Le Palme Pub da solo (`moved` nella sync,
    voce «printing.printer_moved» nel registro) e le comande in attesa partono subito.

  Una scheda che compare a più indirizzi (un router) viene ignorata, e una stampante non passa mai
  a un dispositivo con un'altra scheda. Se si cambia l'indirizzo a mano dal gestionale, la scheda
  salvata si azzera e viene riletta.
- **Controllo all'apertura.** Quando si apre il gestionale in orario di servizio compare
  «Controllo stampanti…», una volta per apertura dell'app:
  1. il gestionale chiede il controllo (`POST /api/v1/admin/printing/check`) e il computer di
     stampa controlla subito ogni stampante, cercandola in rete se non risponde;
  2. il computer manda tutti gli stati (`agent.checked`);
  3. la finestra mostra «Stampanti pronte» e si chiude da sola, oppure elenca cosa sistemare.

  I computer con una versione precedente alla 1.4.0 mostrano lo stato già noto.

## Configurazione nel ristorante: prima Epson TM-T20III

### 1. La stampante in rete

1. Collega la TM-T20III al router o allo switch del locale con un cavo di rete. Il modello
   Ethernet ha la porta LAN dietro.
2. Accendila. Di serie prende l'indirizzo IP dal router (DHCP).
3. Trova l'indirizzo IP (es. `192.168.1.50`) in uno di questi modi:
   - il **foglio di stato della rete**. Con il cavo collegato, tieni premuto per circa 3 secondi
     il piccolo pulsante sul retro, vicino alla presa di rete. Serve la punta di una penna o una
     graffetta. Esce un foglio con «IP Address»;
   - l'elenco dei dispositivi collegati nella pagina del router (cerca «EPSON»);
   - dal computer del locale, dopo il passo 2: `node lepalme-stampa.mjs cerca`.

   Se l'indirizzo è **192.168.192.168**, la stampante non ha ricevuto un indirizzo dal router e
   usa quello di fabbrica. Assegnale un indirizzo della rete del locale con **EpsonNet Config**
   (gratuito, dal sito Epson), oppure chiedi al tecnico di CWA che indirizzo usa.
4. **Consigliato:** nel router fissa quell'indirizzo per la stampante (DHCP «statico», detto
   anche «prenotazione»). Così l'indirizzo non cambia dopo un riavvio. Se la stampante è già
   usata dal gestionale CWA, **non cambiarle l'indirizzo**: usa lo stesso in Le Palme Pub.

### 2. Il computer del locale (un clic, nient'altro da installare)

Va bene qualsiasi computer Windows 10/11 a 64 bit sempre acceso negli orari di servizio, anche
quello della cassa. Deve essere nella **stessa rete** della stampante e avere internet. Non serve
installare niente prima.

1. Sul computer del locale apri il gestionale Le Palme Pub → **Stampanti** → **Installa su questo
   computer**. Si scarica un solo file: «Installa Le Palme Stampa.cmd».
2. Aprilo. Se Windows avvisa che il file viene da internet, scegli «Esegui» (oppure «Ulteriori
   informazioni» → «Esegui comunque»), poi conferma i permessi con «Sì».
3. Il file fa tutto da solo, in circa un minuto:
   - scarica il motore Node.js portatile dal sito ufficiale nodejs.org e ne controlla l'impronta
     SHA-256 ufficiale;
   - scarica Le Palme Stampa e lo collega con la chiave del computer;
   - lo installa in `C:\ProgramData\Le Palme Stampa` come attività che parte a ogni accensione, anche
     senza nessun utente collegato, e si riavvia se si chiude;
   - si cancella da solo, perché contiene la chiave.
4. Il gestionale mostra in diretta **Collegato** e subito dopo le **stampanti trovate in rete**.
   Sul computer puoi vedere lo stato delle stampanti su <http://localhost:47913>.

Da un altro computer (o Linux / Raspberry Pi): **Collega un computer**, poi scarica il file o usa
i comandi in «Altri sistemi e installazione manuale». Su Linux serve Node.js 18 o successivo.

### 3. La stampante in Le Palme Pub

1. Nella finestra di installazione, o in Stampanti → «Trovate in rete», premi **Aggiungi** accanto
   all'indirizzo della stampante. Se non compare: stampante accesa e col cavo di rete? Poi
   **Cerca stampanti**. In alternativa scrivi l'indirizzo IP del foglio di stato.
2. Controlla:
   - **Postazione:** Cucina.
   - **Modello:** Epson TM-T20III.
   - **Tipo di collegamento:** In rete (indirizzo IP), porta `9100`.
   - **Carta:** 80 mm.
3. Premi **Stampa di prova**. Deve uscire «STAMPA DI PROVA» con accenti ed euro leggibili, e la
   carta deve essere tagliata.
4. Prova vera: fai un ordine di prova dal sito e accettalo dalla Cucina. La comanda esce da sola.

La ricerca apre solo una connessione verso la porta 9100 di ogni indirizzo della rete del locale,
senza mandare dati: le altre stampanti (anche quelle da ufficio) non stampano niente.

### Stampanti fiscali Epson (RT) usate per le comande

In molti locali (per esempio con CWA) le comande escono dai registratori telematici Epson
(FP-81 II RT, FP-90 III RT) anche in cucina e al bancone. Le Palme Pub li riconosce nella ricerca
(«Stampante fiscale Epson (RT)») e ci stampa le comande come **documento non fiscale** tramite il
servizio web della stampante (`fpmate.cgi`, porta 80): scontrini e memoria fiscale non vengono
toccati, e alla porta 9100 non viene mandato niente. Modello: «Stampante fiscale RT (FP-81 II,
FP-90 III)», collegamento «In rete (stampante fiscale Epson)». La stampante conferma ogni comanda
stampata e segnala carta finita o coperchio aperto.

### Più stampanti

Aggiungi altre stampanti allo stesso computer. Per ognuna scegli:

- la **postazione**. «Cassa» stampa anche prezzi e totale, come documento non fiscale.
  I piatti escono come sullo scontrino di CWA: quantità, prezzo, codice e nome, totale della
  riga («1x 8,90 N29 - Noodles freschi con manzo in brodo 8,90»). Il codice è il campo
  «Codice» del piatto nel menu; senza prezzi restano quantità, codice e nome.
- le **categorie**. Per esempio il bar riceve solo le bevande; la comanda indica quanti altri
  prodotti ci sono nelle altre postazioni.
- i **tipi di ordine**: solo consegne o solo ritiri.
- il numero di **copie**.

### Convivenza con il gestionale CWA

- Le Palme Pub **non modifica** le impostazioni della stampante: indirizzo, interfaccia e memory
  switch restano quelli di CWA.
- Ogni comanda usa una connessione breve sulla porta 9100, chiusa subito dopo. Se in quel
  momento sta stampando CWA, Le Palme Pub riprova dopo pochi secondi.
- Il controllo dello stato apre una connessione di meno di un secondo, una volta al minuto. Se
  dà fastidio a CWA, disattiva «Controlla carta e coperchio» nella stampante (Modifica).
- Se CWA stampa già le comande della cucina sulla stessa stampante, decidi quale dei due le
  stampa. Altrimenti ogni ordine esce due volte. In Le Palme Pub puoi lasciare la stampa solo a mano
  spegnendo «Stampa da sola quando accetti un ordine».
- Stampante collegata via **USB** al PC con CWA: installala in Windows, condividila
  (Proprietà stampante → Condivisione) e in Le Palme Pub scegli «Condivisa su Windows». Le comande
  passano dalla coda di stampa di Windows, insieme a quelle di CWA. In questo modo lo stato
  della carta non è disponibile.

### Problemi frequenti

| Problema | Cosa fare |
|---|---|
| Computer «Non risponde» | Il computer è acceso e su internet? Riavvialo: il servizio riparte da solo. |
| «La stampante … non risponde» | Stampante accesa e col cavo di rete? Se ha solo cambiato indirizzo, Le Palme Stampa la ritrova da solo entro un minuto circa. Altrimenti: indirizzo IP giusto (foglio di stato)? Sul computer: scorciatoia «Cerca stampanti» nella cartella di Le Palme Stampa |
| Non conosco l'IP | Gestionale → Stampanti → «Cerca stampanti», foglio di stato (pulsantino sul retro, 3 secondi) o elenco del router |
| Accenti sbagliati | Modifica → Avanzate → Tabella caratteri: prova PC850 o Windows-1252 |
| Righe che vanno a capo male | Modifica → Avanzate → Caratteri per riga (80 mm = 48, 58 mm = 35) |
| Comanda «Non stampata» | Ristampala dall'ordine (Comande stampate → Ristampa) o da Stampanti → Riprova |
| Chiave persa o finita in mani sbagliate | Stampanti → Rinnova chiave: la vecchia smette subito di funzionare. Reinstalla con la nuova. |

Nella cartella `C:\ProgramData\Le Palme Stampa` ci sono due scorciatoie:
**Cerca stampanti** (elenca le stampanti in rete) e **Stato stampanti** (apre la pagina di stato).

Comandi utili da un Prompt dei comandi (il motore Node.js è dentro la cartella):

```
cd "C:\ProgramData\Le Palme Stampa"
node\node.exe lepalme-stampa.mjs cerca                  cerca le stampanti in rete
node\node.exe lepalme-stampa.mjs stato 192.168.1.50     carta, coperchio, errori
node\node.exe lepalme-stampa.mjs prova 192.168.1.50     stampa una prova senza passare da Le Palme Pub
node\node.exe lepalme-stampa.mjs disinstalla            toglie l'avvio automatico
```

Il registro del servizio è in `C:\ProgramData\Le Palme Stampa\logs\lepalme-stampa.log`.
