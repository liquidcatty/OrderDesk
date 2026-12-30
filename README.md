# OrderDesk · od zamówienia B2B do ERP

[![Testy](https://github.com/liquidcatty/OrderDesk/actions/workflows/test.yml/badge.svg)](https://github.com/liquidcatty/OrderDesk/actions/workflows/test.yml)
[Workflow n8n](OrderDesk.json) · [Przykładowe zamówienie](example.json) · [Scenariusze testowe](tests/domain.test.js) · [English overview](#english-overview)

**Co się stanie, gdy ERP przyjmie zamówienie, ale połączenie zerwie się przed odpowiedzią?** W OrderDesk można odtworzyć ten błąd jednym przełącznikiem. Po ponowieniu wysyłki hurtownia ma jeden dokument w ERP i jedną rezerwację w magazynie. Dziennik pokazuje obie próby.

![Panel operacyjny z różnicą ceny do akceptacji i symulatorem awarii](preview.png)

## Problem hurtowni

Dystrybutor oświetlenia przyjmuje zamówienia z portalu partnerów. Klient potrafi ponownie wysłać ten sam numer PO, podać starą cenę albo zamówić więcej sztuk, niż zostało na półce. Ręczne przepisywanie każdego dokumentu spowalnia realizację. Automatyczna akceptacja wszystkiego grozi podwójną wysyłką i sprzedażą poniżej uzgodnionej ceny.

OrderDesk przyjmuje ustrukturyzowany JSON. n8n sprawdza zamówienie, pobiera warunki handlowe i rozdziela pracę między ścieżkę automatyczną a operatora. Operator może zaakceptować odstępstwo cenowe lub przekroczenie limitu wartości zamówienia. Brakujący towar musi najpierw trafić na stan. Każde przyjęte zamówienie czeka na potwierdzenie ERP.

To kompletne **lokalne demo na fikcyjnych danych**. Katalog, magazyn i API ERP działają w lokalnym serwisie. Możesz przeprowadzić prezentację bez kont w usługach zewnętrznych. Projekt nie wysyła wiadomości, faktur ani zamówień do firm.

## Uruchomienie

Użyj Node.js 24 LTS z npm. Polecenia wykonaj w katalogu repozytorium. Na Windows możesz użyć `npm.cmd` zamiast `npm`.

```sh
git clone https://github.com/liquidcatty/OrderDesk.git
cd OrderDesk
npm run setup
npm run live
```

Pierwsze polecenie npm pobiera n8n 2.50.22 i jego zależności do `.runtime/engine`. Instalacja może potrwać kilka minut. Drugie importuje [OrderDesk.json](OrderDesk.json), publikuje workflow w profilu `.runtime/profile` i uruchamia serwer. Poczekaj na gotowość n8n. Otwórz **[panel zamówień](http://127.0.0.1:8787)**. [Edytor n8n](http://127.0.0.1:5678) służy do oglądania wykonań i grafu. Przy pierwszym wejściu może poprosić o utworzenie lokalnego właściciela.

- Porty 5678, 5679 i 8787 muszą być wolne. Usługi działają na tym samym komputerze. Zatrzymasz je przez Ctrl+C.
- Każde `npm run live` ponownie importuje wersję z repozytorium do profilu demo. Przed restartem wyeksportuj ręczne zmiany z edytora. Nie wskazuj profilu produkcyjnego.
- Masz już lokalną instancję n8n na porcie 5678? Zaimportuj JSON w edytorze, opublikuj workflow i wykonaj `npm start`. Dla kontenera trzeba zmienić adresy HTTP, gdyż `127.0.0.1` wewnątrz kontenera wskazuje sam kontener.
- **Szybki pokaz bez instalacji n8n** — `npm run demo`. Ten tryb używa tych samych reguł i bazy, a orkiestrację wykonuje Node.js. Nagłówek panelu wskazuje wybrany tryb.
- Dane pozostają w `desk.sqlite`. Aby zacząć od zera, ustaw `DESK_DB` na nową ścieżkę przed startem, np. w PowerShell `$env:DESK_DB = 'pokaz-02.sqlite'`. Wartość `:memory:` daje jednorazową sesję.

## Pokaz w trzy minuty

Zacznij z pustą bazą. Rozwijaj wiersze kliknięciem. Przycisk **Wyślij kolejne z kolejki** przyspiesza pokaz. Zegar uruchamia tę samą operację co 10 sekund.

| Krok | Co zrobić | Po czym poznać, że działa |
|---|---|---|
| 1 | Wybierz **Utrata potwierdzenia** w symulatorze ERP. Dodaj zamówienie zgodne z umową. | Zapas LED-24 spada ze 120 do 118. Po pierwszej wysyłce ERP ma dokument, a wiersz czeka na ponowienie. |
| 2 | Kliknij **Powtórz wejście** i zaczekaj na kolejną wysyłkę. | Jeden wiersz, 118 sztuk, dwie próby, jeden dokument ERP. Przywróć poprawne działanie ERP. |
| 3 | Dodaj **Różnicę ceny**. Rozwiń wiersz i zaakceptuj lub odrzuć. | Dopiero akceptacja rezerwuje 10 sztuk KIT-10 po 21 zł zamiast katalogowych 25 zł. |
| 4 | Dodaj **Brak towaru**. Spróbuj zaakceptować. Dodaj 100 sztuk DRV-60 i zaakceptuj ponownie. | Pierwsza próba jest blokowana. Po uzupełnieniu zostaje 95 sztuk. |
| 5 | Ustaw **Trwałe odrzucenie**, dodaj poprawne zamówienie i poczekaj na wysyłkę. Przywróć ERP, wybierz **Wznów**. | Zlecenie zachowuje rezerwację. Wznowienie nie pobiera ponownie towaru. |

## Jak przebiega proces

```mermaid
flowchart LR
  A[POST orders] --> B{Walidacja i klucz PO}
  B -->|Błąd lub powtórka| C[Odpowiedź HTTP]
  B -->|Nowe| D{Cena, zapas, limit}
  D -->|Zgodne| E[Rezerwacja i kolejka]
  D -->|Wyjątek| F[Decyzja operatora]
  F -->|Odrzuć| G[Zamknięte]
  F -->|Akceptuj i sprawdź stan| E
  E --> H[Zegar lub POST dispatch]
  H --> I[Przejęcie zadania na 30 s]
  I --> J{ERP}
  J -->|Potwierdzenie| K[Zapis numeru ERP]
  J -->|Błąd przejściowy| H
  J -->|Błąd trwały lub limit prób| L[Wstrzymane]
  L -->|Wznów| H
```

**Podział odpowiedzialności.** W [grafie n8n](OrderDesk.json) są trzy webhooki, harmonogram, walidacja w węzłach Code, rozgałęzienia IF, żądania HTTP i odpowiedzi. [Serwis](server.js) udostępnia panel, lokalne API i adapter ERP. [SQLite](store.js) pilnuje spójności danych. Rezerwacja i zmiana statusu na `queued` zachodzą w jednej transakcji. Sam wiersz zamówienia pełni rolę trwałego wpisu kolejki.

| Ryzyko | Mechanizm | Zachowanie w razie problemu |
|---|---|---|
| Ponowna dostawa webhooka | Unikalna para klient + PO, porządkowanie pozycji po SKU | Ten sam dokument zwraca poprzedni wynik. Inna treść pod tym kluczem daje 409. |
| Dwie osoby kupują ostatnią sztukę | Ponowna ocena wewnątrz `BEGIN IMMEDIATE` i warunkowe odjęcie zapasu | Zmiana ścieżki daje 409. Po ponowieniu dokument trafia do aktualnej ścieżki. |
| Awaria po pobraniu zadania | Token dzierżawy ważny dla bieżącego pobrania | Po 30 s inny przebieg może przejąć pracę. Spóźniona odpowiedź ze starym tokenem jest odrzucana. |
| Niedostępne ERP | Ponowienia po co najmniej 5 i 10 s | Po trzech rozliczonych nieudanych próbach lub trwałym błędzie potrzebna jest decyzja operatora. |
| ERP zapisało dokument, a odpowiedź zginęła | ERP używa ID zamówienia jako unikalnego klucza | Kolejne żądanie z tym samym ładunkiem zwraca ten sam numer. |

Gwarancja pojedynczego dokumentu zależy od obsługi idempotencji przez docelowy ERP. Transport dopuszcza powtórzenia. Jeśli rzeczywisty ERP nie obsługuje kluczy idempotencji, przed ponowieniem trzeba uzgodnić stan po unikalnym numerze zewnętrznym. Symulator utraty potwierdzenia zapisuje dokument i zwraca sygnał błędu przejściowego. Nie zrywa fizycznego połączenia TCP.

## Kontrakt integracyjny

```sh
curl -i http://127.0.0.1:8787/api/orders -H "Content-Type: application/json" --data-binary @example.json
```

W Windows użyj `curl.exe` oraz `"@example.json"`. [Przykład](example.json) zawiera 8 sztuk LED-24 i 2 sztuki DRV-60 o łącznej wartości 880 zł netto. Ceny jednostkowe i suma są liczbami całkowitymi w groszach. Dozwolona waluta to PLN. Identyfikatory mają 1–40 znaków, wielkie litery ASCII, cyfry i łączniki, z literą lub cyfrą na początku. Od 1 do 50 unikalnych pozycji, po 1–10 000 sztuk. Limit pojedynczego zamówienia wynosi 5 000 zł dla NOVA i 15 000 zł dla ATLAS.

| Metoda i ścieżka panelu | Dane | Skutek |
|---|---|---|
| POST `/api/orders` | [JSON](example.json) | 200 z `id` i `state`, 409 przy konflikcie, 422 przy błędzie danych |
| POST `/api/decision` | `{"id":1,"action":"approve"}` | Akcje `approve`, `reject` lub `replay`. Nieaktualna decyzja daje 409. |
| POST `/api/dispatch` | `{}` | Jedno gotowe zadanie lub `{"idle":true}` |
| GET `/api/state` | — | 100 ostatnich zamówień, 30 zdarzeń, zapas, liczba dokumentów ERP |
| POST `/api/fault` | `{"mode":"lost"}` | Globalny tryb demonstracyjny `ok`, `lost`, `down` lub `reject` |
| POST `/api/restock` | `{"sku":"DRV-60"}` | Przyjęcie 100 sztuk |

W trybie n8n pierwsze trzy wywołania trafiają do `/webhook/desk/orders`, `/webhook/desk/decision` i `/webhook/desk/dispatch` na porcie 5678. Węzły HTTP używają tras `/internal/*` na porcie 8787. Błędy biznesowe na tych trasach są przekazywane w polu `status`, które węzeł odpowiedzi przekształca na kod HTTP.

## Testy i utrzymanie

```sh
npm test
npm run build
git diff --exit-code OrderDesk.json
```

[Reguły](policy.js) są wspólne dla symulatora i kodu osadzonego przez [generator](workflow.js) w JSON. Po ich zmianie przebuduj workflow. [Testy](tests/domain.test.js) używają baz w pamięci i kontrolowanego zegara. [GitHub Actions](.github/workflows/test.yml) sprawdza również zgodność eksportu i komunikację HTTP.

Do testu całego procesu uruchom `npm run live` na **pustej bazie demonstracyjnej**. W drugim terminalu wykonaj `node smoke.js`. Dla `npm run demo` użyj `node smoke.js --standalone`. Test wysyła dwa równoczesne żądania, zmienia tryb ERP i pozostawia dwa dokumenty. Nie uruchamiaj go na danych klienta.

Jeśli panel zgłasza błąd 502, sprawdź gotowość n8n, publikację workflow i adresy węzłów HTTP. Przy statusie `sending` po przerwanym wykonaniu odczekaj czas dzierżawy. Przy `dead` sprawdź przyczynę w ERP przed wznowieniem. Wstrzymane dokumenty trzymają zapas do wyjaśnienia.

## Granice demo i wdrożenie u klienta

- Tylko lokalne, zaufane środowisko. Endpointy demo nie mają logowania ani kontroli ról. Nie wystawiaj ich do internetu. Do wdrożenia potrzebne są uwierzytelnione webhooki, uprawnienia operatorów, identyfikacja zatwierdzającego, TLS i zarządzanie sekretami.
- Stan magazynowy jest lokalny. Przy integracji z WMS rezerwacje musi kontrolować system będący źródłem prawdy o zapasie. Osobno trzeba ustalić anulowanie rezerwacji i uzgadnianie niedostarczonych dokumentów.
- Zegar pobiera jedno zadanie na 10 s. Przy większym ruchu zmierz czas oczekiwania, dobierz współbieżność do limitów ERP i dodaj alerty o zaległościach. Awarie przed rozliczeniem dzierżawy wymagają niezależnego monitoringu.
- Efekt biznesowy można mierzyć udziałem zamówień bez ręcznej decyzji, medianą czasu od przyjęcia do ERP i liczbą wyjątków po terminie. Wartości w panelu pochodzą z demo. Brak deklarowanych oszczędności bez pomiarów u klienta.

## English overview

OrderDesk automates wholesale purchase orders using n8n, Node.js and SQLite. A local operations console lets you reproduce duplicate submissions, price exceptions, stock contention and missing ERP acknowledgements. Run `npm run setup` followed by `npm run live` for the n8n workflow or `npm run demo` for the standalone simulator. Open [the console](http://127.0.0.1:8787). The ERP is simulated, all records are synthetic and the endpoints are designed for trusted local use only.
