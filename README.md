# Esploratore Street View del paese

Web app per esplorare un paese in Street View con tastiera, mouse o joypad
(DualSense / Xbox), tenendo traccia delle vie già percorse. Nata per ritrovare
un posto visto una volta, di cui si ricorda solo il nome del paese.

## Cosa fa

1. **Ricerca del paese**: scrivi il nome (es. "Ispra") e scegli il comune; il confine arriva da OpenStreetMap.
2. **Elenco delle vie** dentro il confine (OpenStreetMap / Overpass).
3. **Street View a schermo intero**, partendo dal centro del paese.
4. **Comandi**: tastiera (WASD / frecce), mouse, joypad (stick sinistro per muoverti, destro per guardare).
5. **Minimappa** con confine, posizione, vie da fare (grigio) e percorse (verde), il tuo percorso (arancione).
6. **Già passato qui**: avviso quando torni in un punto visto, e nella bussola le direzioni già viste sono verdi.
7. **Percentuale di esplorazione** e **via da esplorare più vicina** (tasto N / Y / △).
8. **Salvataggio automatico** nel browser, con esporta / importa.
9. **Segnaposto "forse è qui"** (B / X / □) con note e link a Google Maps.
10. Ricerca di luoghi dentro il paese (chiesa, lago, bar...).
11. **Zone di esclusione** (⛔ sulla mappa): poligoni con punti magnetici; le strade dentro non contano nella percentuale.

## Comandi

| | Tastiera e mouse | Joypad |
|---|---|---|
| Avanti / indietro | W S o ↑ ↓ | Stick sinistro, A / B (✕ / ○), croce |
| Girarsi | A D o ← →, trascina | Stick, grilletti, croce ← → |
| Guarda su / giù | R / F | Stick destro |
| Segnaposto "forse è qui" | B o Spazio | X / □ |
| Salva il luogo ❤ | P | View / Share |
| Via più vicina da esplorare | N | Y / △ |
| Torna all'ultimo incrocio | I o Backspace | LB / L1 |
| Mappa grande | M | Menu / Options |
| Elenco e ricerca | L | R3 |
| Aiuto | H | View / Share |

## Chiave Google Maps

Serve una chiave **Google Maps** (inizia con `AIza`) con *Maps JavaScript API* attiva.
L'app la chiede al primo avvio e la salva **solo nel tuo browser**: non va mai messa
nel codice o nel repository. Limita la chiave al dominio del sito (es.
`https://tuonome.github.io/*`). Per uso personale si resta nella quota gratuita mensile.

## Avvio

È un sito statico, senza build. Si pubblica con GitHub Pages (Settings → Pages →
Deploy from branch → `main` / root) oppure in locale:

```
python3 -m http.server 8000
```

e apri http://localhost:8000.

Dati: © OpenStreetMap contributors (ODbL), immagini © Google.

## Aggiornamenti

Quando cambi CSS o JS, aumenta il numero `?v=` in `index.html` e negli `import` dei file `js/`, così i browser non usano la versione vecchia in cache.
