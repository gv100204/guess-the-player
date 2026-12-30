// ---------------------------------------------------------------------------
// club-names.mjs
//
// Lo stesso club scritto in due modi dentro UNA carriera: di solito uno viene
// da API-Football e l'altro da Wikipedia ("Johor Darul Takzim FC" e "Johor
// Darul Ta'zim"), quindi la stessa permanenza compariva due volte.
//
// Le equivalenze valgono solo quando i nomi stanno nella stessa carriera:
// "Aris" da solo può essere Salonicco o Limassol, quindi qui non è un alias
// generale come CLUB_ALIASES. L'elenco viene dai casi in cui le due righe di
// uno stesso giocatore hanno presenze e gol identici, controllati a mano.
// Il primo nome di ogni riga è quello mostrato nel gioco. Se il club ha cambiato
// nome nel tempo (RENAMED), vale quello che Wikipedia usa in quella carriera.
// ---------------------------------------------------------------------------

const SAME_CLUB = `
Waasland-Beveren|SK Beveren
Pergolettese|Pizzighettone
Estrela da Amadora|Estrela|Estrela Amadora|Estrela Calheta
FCSB|Steaua București
Nea Salamina|Nea Salamis
Royal Excel Mouscron|Mouscron-Péruwelz|Mouscron
AGF|Aarhus
1860 München II|1860 Munich II
Hammarby IF|Hammarby FF|Hammarby
Hammarby TFF|Hammarby Talang
Union Saint-Gilloise|Union St. Gilloise|Union SG
Qabala|Gabala
Khor Fakkan|Khorfakkan
Apollon Smyrnis|Apollon Smirnis
Al-Taawoun|Al Taawon
Red Bull Brasil|RB Brasil
Villarreal C|Villarreal III
Real Madrid C|Real Madrid III
Real Sociedad C|Real Sociedad III
Sevilla C|Sevilla III
Las Palmas C|Las Palmas III
Al-Hazem|Al-Hazm
União da Madeira|U. Madeira
Cova da Piedade|Cova De Piedade|Cova Piedade
Al-Batin|Al Baten
Pandurii Târgu Jiu|Pandurii TG JIU
Neftçi Baku|Neftchi Baku|Neftçi
Odisha|Delhi Dynamos
AaB|Aalborg
Fréjus Saint-Raphaël|Fréjus St-Raphaël
Torpedo Moscow|Torpedo Moskva
Al-Tai|Al Taee
Reus|Reddis
Wehen Wiesbaden|SV Wehen
Deportes La Serena|D. La Serena
Hebei China Fortune|Hebei Zhongji|Hebei FC
Johor Darul Ta'zim|Johor Darul Takzim FC
Erzurumspor|Erzurumspor FK|BB Erzurumspor
Al-Orobah|Al Orubah
Carpi|Athletic Carpi
D.C. United|DC United
WSG Tirol|WSG Wattens
Deportivo La Coruña|Deportivo A Coruña
OB|Odense
Shanghai Port|SHANGHAI SIPG
Angers II|Angers SCO II
SCR Altach|Rheindorf Altach
Liaoning Whowin|liaoning hongyun FC
Bourg-Péronnas|Bourg-en-bresse 01|Bourg-en-Bresse
Paris 13 Atletico|Gobelins
Universidad San Martín|U. San Martin
Dalian Professional|Dalian Aerbin|Dalian Yifang|Dalian Pro
Polonia Warsaw|Polonia Warszawa
CF Montréal|Montreal Impact
Chania|Kissamikos
Shenzhen FC|Shenzhen Ruby FC|Shenzhen
Mineros de Guayana|Mineros de Guyana
Universidad Central|UCV
Jeonbuk Hyundai Motors|Jeonbuk Motors
HamKam|Ham-Kam
Tianjin Jinmen Tiger|Tianjin Teda
Akhisarspor|Akhisar Belediyespor
Morelia|Monarcas|Atlético Morelia
Alania Vladikavkaz|Alaniya Vladikavkaz
Ayr United|Ayr Utd
Busan IPark|Busan I Park
Olympiacos B|Olympiakos Piraeus II
Qingdao Hainiu|Qingdao Jonoon
S.S. Reyes|SS Reyes
Costa Brava|Llagostera
Vitória de Setúbal|Vitoria Setubal|Vitória FC
Internacional de Bogotá|La Equidad
Evian|Evian TG|Évian|Thonon Évian|Evian Thonon Gaillard
Espérance de Tunis|ES Tunis|Espérance Tunis
Shijiazhuang Ever Bright|Shijiazhuang Y. J.|Cangzhou Mighty Lions
Vitória SC B|Guimaraes B|Vitória Guimarães B
Sumqayıt|Sumgayit
Kyzylzhar|Kyzyl-Zhar
Lion City Sailors|Home United
Sabail|Səbail
Lusitano Vildemoinhos|Lusitano FCV
Hanoi FC|Ha Noi|Hanoi
Dynamo Brest|Dinamo Brest
TPS|Turku PS
Akhmat Grozny|Akhmat|Terek Grozny
Tianjin Tianhai|Tianjin Songjiang|Tianjin Quanjian
Suwon Samsung Bluewings|Suwon Bluewings
Fehérvár|Fehérvár FC|Videoton
Sektzia Ness Ziona|Sektzia Nes Tziona
Guangzhou City|Guangzhou R&F
Osmanlıspor|Ankaraspor
Pumas UNAM|U.N.A.M. - Pumas
Qingdao West Coast|Qingdao Youth Island
Blau-Weiß Linz|FC BW Linz
Bethlehem Steel|Philadelphia Union II
RKC Waalwijk|Waalwijk|RKC
Shanghai Shenhua|Shanghai Greenland Shenhua
Odd|ODD Ballklubb|Odd Grenland
Almere City FC|Omniworld
Athletic Bilbao B|Athletic Club II|Bilbao Athletic
Arminia Bielefeld II|Arminia II
RWDM|RWD Molenbeek|RWDM Brussels
Lokomotivi Tbilisi|Locomotive Tbilisi
Club NXT|Club Brugge II
Pafos|AEP|AEP Paphos
Zhejiang|Hangzhou Greentown|Zhejiang Greentown|Zhejiang FC
Independiente Rivadavia|Independ. Rivadavia
América de Natal|America-RN
Karlsruher SC II|Karlsruhe II
Gaziantep FK|Gazişehir Gaziantep|Gazişehir
Omonia 29M|Omonia 29is Maiou
Șelimbăr|1599 Șelimbăr|Viitorul Şelimbăr
Astra Giurgiu|FC Astra Giurgiu|Astra Ploiești
RSCA Futures|RSC Anderlecht II
Beijing Guoan|Beijing Sinobo Guoan
Guizhou Hengfeng|Guizhou Zhicheng
Xanthi|Skoda Xanthi|Xanthi FC
AFC Eskilstuna|Väsby United
Al-Qadsiah|Al-Qadisiyah FC
Monts d'Or Azergues|Chasselay MDA
Puskás Akadémia|Puskas Academy
İstanbul Başakşehir|Başakşehir|İstanbul BB|Istanbul Basaksehir
Muscelul Câmpulung|AFC Câmpulung Muscel|Muscelul Câmpulung Elite
Daejeon Hana Citizen|Daejeon Citizen
Sud América|SUD America
Interblock|IB 1975 Ljubljana
San Marino|San Marino Calcio|Victor San Marino
Gimnasia La Plata|Gimnasia L.P.|Gimnasia-LP|Gimnasia y Esgrima
Olímpico do Montijo|Olímpico Montijo
Admira Wacker II|Admira II|Admira Wacker Amateure
Gyeongju KHNP|Gyeongju HNP
Ząbkovia Ząbki|Dolcan Ząbki
Estrela Vendas Novas|Estrela V.N.
Isloch Minsk Raion|FC Isloch Minsk R.
Audax Italiano|A. Italiano
Academica Clinceni|FC Clinceni
Suwon FC|Suwon City FC
Wuhan Zall|Wuhan FC|Wuhan Yangtze River
Mouloudia Oujda|MC Oujda
Al-Ahli Doha|Al Ahli Doha|Al Ahli SC
Inverness Caledonian Thistle|Inverness CT
Henan Songshan Longmen|Henan Jianye|Henan FC
Red Bull Bragantino|RB Bragantino|Bragantino
Eintracht Braunschweig II|Eintracht Braunschw. II
ATK|Atlético Kolkata|Atlético de Kolkata
Hearts|Heart Of Midlothian
Olympiacos Volos|Olympiakos Volos
Çanakkale Dardanel|Dardanelspor
Guizhou Renhe|Beijing Renhe
Olympique Alès|Olympique d'Alès
Al-Shahaniya|Al Shahania|Al Shahaniya
Yanbian Funde|Yanbian Tigers FC
Metalac Gornji Milanovac|Metalac GM
Rabotnički|FK Rabotnicki|Rabotnichki
Jong Ajax|Ajax II
Dynamo Makhachkala|Dinamo Makhachkala
Deportivo La Coruña B|Deportivo La Coruña II|Deportivo B
San Martín de San Juan|San Martin S.J.|San Martín SJ
Celta B|Celta Vigo B|Celta de Vigo II
San Rafael|Sant Rafel
Dynamo-2 Kyiv|Dynamo Kyiv II
Oleksandriya|Oleksandria
Pécsi MFC|PMFC
Urartu|FC Urartu|Banants
Viktoria Berlin|BFC Viktoria 1889
Berliner AK 07|BAK '07
Bayer Leverkusen|Bayer 04 Leverkusen
Fatih Karagümrük|Fath Karagümrük
1. FC Düren|Düren Merzenich
Bruk-Bet Termalica|Nieciecza
Menemenspor|Menemen FK
Kapfenberger SV|SV Kapfenberg
Independiente del Valle|Independiente DV
Whitecaps FC 2|Vancouver Whitecaps II
Gimcheon Sangmu|Gimcheon Sangmu (draft)|Gimcheon Sangmu FC
SV Lippstadt|Lippstadt 08
Austria Wien II|Austria Vienna (Am)
Illichivets Mariupol|FC Mariupol
Türkgücü München|Türkgücü-Ataspor
Dinamo Tbilisi II|Dinamo-2 Tbilisi
RFS|Rīgas FS
FC Homburg|FC 08 Homburg
Saburtalo Tbilisi|FC Iberia 1999
C'Chartres|C' Chartres
Al-Duhail|Al-Duhail SC|Lekhwiya
América Mineiro|América-MG
Mersin İdmanyurdu|Mersin Talimyurdu SK
Étoile du Sahel|ES Sahel
Rockdale Ilinden|Rockdale City Suns
Keşla|Keşla FK|Şamaxı FK
Sarıyer|Sariyerspor
Chambly|Chambly Thelle FC|FC Chambly
Qingdao FC|Qingdao Huanghai
Atlanta United 2|Atlanta United II
Jiangsu Suning|Jiangsu Sainty
Guangxi Pingguo Haliao|Guangxi Baoyun
Deportivo Lara|ACD Lara
Amiens B|AC Amiens
Etimesgutspor|Etimesgut SK
Mont-de-Marsan|Stade Montois
Al-Sharjah|Sharjah FC
Entente SSG|Entente S St Gratien|L'Entente SSG
UT Pétange|Union Titus Petange
Athletico Marseille|Consolat|Marseille Consolat
Mantes|FC Mantois|Mantes 78
Olimpik Sarajevo|Olimpic
Riteriai|FK Trakai
Saint-Ouen-l'Aumône|AS Saint-Ouen-l'Aumône|St Ouen l'Aumône
Polissya Zhytomyr|Polessya
Radnički Kragujevac|Radnicki 1923
Metalurh Zaporizhzhia|Metalurh Zaporizhya
TOP Oss|FC OSS
Neftekhimik Nizhnekamsk|FK Neftekhimik
Jong Sparta|Sparta Rotterdam II|Jong Sparta Rotterdam
Egnatia|Egnatia Rrogozhinë|KF Egnatia
River Plate Montevideo|CA River Plate|River Plate (UY)
Ararat Moscow|Ararat-Moskva
OH Leuven|Oud-Heverlee Leuven
Kaspiy|Caspiy
Guaratinguetá|Guaratingutá
Naval 1º de Maio|Naval 1893
Drava Ptuj|NŠ Drava
Levadia Tallinn|FC Levadia Tallinn|FCI Levadia
Guarani|Guarani Campinas|Guarani-SP
Santa Rita|Corinthians Alagoano
J. Malucelli|Corinthians Paranaense
Mezőkövesd|Mezokovesd-zsory|Mezőkövesdi
Spartak Subotica|FK Spartak Zdrepceva KRV
Sporting Covilhã|SC Covilha|Covilhã
Shijiazhuang Gongfu|Hebei Kungfu
Hapoel Nof HaGalil|Hapoel Nazareth Illit
SKA-Khabarovsk|SKA-Energiya Khabarovsk
Orange County SC|LA Blues
Persikabo 1973|PS TIRA
Malut United|Java United
Shandong Taishan|Shandong Luneng
Wydad Casablanca|Wydad AC
Zestafoni|Zestaponi
Ashdod|Ashod
B-SAD B|Belenenses II
Ventura County|LA Galaxy II
Chungnam Asan|Asan Mugunghwa
Rodina Moscow|Rodina Moskva
América de Teófilo Otoni|America TO
Betis B|Betis Deportivo|Real Betis II
LDU de Quito|Liga de Quito|LDU Quito
Operário Ferroviário|Operario-PR
Wacker Innsbruck II|Wacker Innsbruck (Am)
Dalian Yingbo|Dalian Zhixing
Oliveira do Hospital|Oliveira Hospital
Jong Gent|KAA Gent II
Larissa|AEL|Larisa
Hellas Verona|Verona
Charlton|Charlton Athletic
Vicenza|Vicenza Virtus
Rapid București|Rapid
AIK|AIK Stockholm
Estudiantes|Estudiantes L.P.
Troyes|Estac Troyes|Troyes AC
Ulsan HD|Ulsan Hyundai FC
Crewe|Crewe Alexandra
Celta Vigo|Celta
Real Murcia|Murcia
L'Hospitalet|Hospitalet
Greuther Fürth|SpVgg Greuther Fürth
Siena|Robur Siena
Zrinjski Mostar|Zrinjski
Real Madrid Castilla|Real Madrid II
Zenit|Zenit Saint Petersburg|Zenit St. Petersburg
Deportivo Saprissa|Saprissa
Recreativo Huelva|Recreativo
SC Paderborn 07|SC Paderborn
Belenenses|CF Os Belenenses
Nong Bua Pitchaya|Nongbua Pitchaya
Belgrano|Belgrano Cordoba
AZ|AZ Alkmaar
Ferencváros|Ferencvarosi TC
Alajuelense|LD Alajuelense
Roda JC|Roda
Club Brugge|Club Brugge KV
Valladolid B|Real Valladolid II
Colón|Colon Santa Fe
Napredak Kruševac|Napredak
Sabah FA|Sabah
Jong Genk|KRC Genk II
Atlético CP|Atlético
Pyunik|Pyunik Yerevan
Deportivo Recoleta|Recoleta FC
Slaven Belupo|NK Slaven Belupo
Chievo|ChievoVerona|Chievo Verona
Hajduk Split|HNK Hajduk Split
Miramar Misiones|Miramar
Viktoria Plzeň|Plzen
Universitario de Deportes|Universitario
PSV Eindhoven|PSV
Šampion Celje|Šampion
West Brom|West Bromwich Albion
Wigan|Wigan Athletic
Plymouth|Plymouth Argyle
Preston|Preston North End
Rennes|Stade Rennais
Gençlerbirliği|Gençlerbirliği S.K.
Persija Jakarta|Persija
New York Red Bulls II|New York RB II
Red Star FC|RED Star FC 93|Red Star
Montevideo Wanderers|Wanderers
NEC Nijmegen|NEC
Salamanca|Salamanca UDS
Clermont Foot|Clermont
Lausanne-Sport|Lausanne
Alavés B|Deportivo Alavés II
Turan Tovuz|Turan
Urawa Red Diamonds|Urawa
NK Zagreb|Zagreb
Hamburger SV II|Hamburg II
Herediano|CS Herediano
LASK|Lask Linz
Anzhi Makhachkala|Anzhi
Aris Thessalonikis|Aris
Antwerp|Royal Antwerp
Young Boys|BSC Young Boys
Brest|Stade Brestois 29
Budapest Honvéd|Honvéd|Budapest Honved
Racing Union|Racing FC Union Luxembourg
Deportivo Táchira|Táchira|Deportivo Tachira FC
Châteauroux|LB Châteauroux
Kristiansund|Kristiansund BK
Quevilly-Rouen|Quevilly
Lokomotiv Moscow|Lokomotiv
Nacional|Nacional Madeira
Évreux|Évreux 27
Ceuta|AD Ceuta FC
NK Zadar|Zadar
Brighton|Brighton & Hove Albion
Rijeka|HNK Rijeka
Jaguares de Chiapas|Chiapas
Dundee United|Dundee Utd`;

// Nomi che possono indicare anche due club diversi: non si uniscono, si toglie
// solo la riga di Wikipedia che ripete presenze e gol identici negli stessi anni.
const MAYBE_SAME = `
B-SAD|Belenenses|Belenenses SAD
AEL|AEL Limassol
Alianza Petrolera|Alianza Valledupar
Metalist|Metal Kharkiv|Metalist Kharkiv
Racing Club|Racing Montevideo
Independiente|Independiente F.b.c.|Independiente CG
Athletic Club|Athletic-MG
Sporting B|Sporting CP B|Sporting Gijón II|Sporting Atlético
Tuzlaspor|Beykoz Anadolu
Juniors OÖ|Lask Juniors Linz|Pasching
Damash Gilan|Shahre Baran
Al Urooba|Dibba Al Hisn
Standard de Liège 16|Standard Liège II
Pro Vasto|Vastese
Sonora|Cimarrones
Gaziantep BB|Gaziantep FK
Harrisburg City Islanders|Penn`;

// Primi nomi delle righe di SAME_CLUB in cui i nomi sono di epoche diverse.
const RENAMED = new Set(`Pergolettese|FCSB|Odisha|Hebei China Fortune|WSG Tirol|Shanghai Port|Paris 13 Atletico|Dalian Professional|CF Montréal|Chania|Shenzhen FC
Tianjin Jinmen Tiger|Akhisarspor|Morelia|Qingdao Hainiu|Costa Brava|Internacional de Bogotá|Shijiazhuang Ever Bright|Lion City Sailors
Akhmat Grozny|Tianjin Tianhai|Fehérvár|Guangzhou City|Osmanlıspor|Qingdao West Coast|Bethlehem Steel|Almere City FC|Club NXT|Pafos|Zhejiang
Gaziantep FK|Șelimbăr|RSCA Futures|Guizhou Hengfeng|AFC Eskilstuna|Monts d'Or Azergues|İstanbul Başakşehir|Muscelul Câmpulung
Daejeon Hana Citizen|Wuhan Zall|Henan Songshan Longmen|Red Bull Bragantino|ATK|Guizhou Renhe|Yanbian Funde|Hammarby TFF|Urartu|Astra Giurgiu
Viktoria Berlin|Bruk-Bet Termalica|Menemenspor|Illichivets Mariupol|Türkgücü München|Saburtalo Tbilisi|Al-Duhail|Keşla|Qingdao FC|Reus
Jiangsu Suning|Athletico Marseille|Riteriai|TOP Oss|Santa Rita|J. Malucelli|Shijiazhuang Gongfu|Hapoel Nof HaGalil|SKA-Khabarovsk
Orange County SC|Persikabo 1973|Malut United|Shandong Taishan|Ventura County|Chungnam Asan|Dalian Yingbo|Ulsan HD|Waasland-Beveren
Royal Excel Mouscron|Guangxi Pingguo Haliao|Rockdale Ilinden|RWDM|San Marino|Interblock|Zenit`.split(/[|\n]/));

export function createClubUnifier(normClub, clubsMatchLoose, isReserveOf) {
  const load = (text) => {
    const m = new Map();
    text.trim().split("\n").forEach((line) => {
      const names = line.split("|");
      names.forEach((name) => {
        const k = normClub(name);
        if (!m.has(k)) m.set(k, new Set());
        m.get(k).add(names[0]);
      });
    });
    return m;
  };
  const same = load(SAME_CLUB), maybe = load(MAYBE_SAME);
  const shared = (m, a, b) => {
    const x = m.get(normClub(a)), y = m.get(normClub(b));
    if (x && y) for (const g of x) if (y.has(g)) return g;
    return null;
  };
  // Stesso nome scritto con o senza accenti e sigle, oppure nella tabella.
  const isSame = (a, b) => normClub(a) === normClub(b) || shared(same, a, b) != null;
  // Due sigle spagnole diverse sono due club diversi: SD Logroñés e UD Logroñés.
  const sigla = (x) => /^(SD|UD|CD|AD) /.exec(x)?.[1];
  const loose = (a, b) => clubsMatchLoose(normClub(a), normClub(b)) && !(sigla(a) && sigla(b) && sigla(a) !== sigla(b)); // "Trapani" e "Trapani 1905"
  const shown = { "Argentinos JRS": "Argentinos Juniors", "U. Catolica": "Universidad Católica" };
  const accents = (x) => (x.match(/[^\x00-\x7f]/g) || []).length;

  const isWikiBlock = (r) => r.blockToYear != null && r.source === "wikipedia";
  const totals = (rows) => rows.reduce((t, r) => [t[0] + (r.apps || 0), t[1] + (r.goals || 0)], [0, 0]);

  // Un blocco di Wikipedia che ripete righe già nostre, scritte con un altro
  // nome: true se è inutile. Le righe stagione per stagione valgono di più.
  function repeats(b, records, matches, line) {
    if (b.apps == null) return null;
    const twins = records.filter((r) => r !== b && matches(r.club, b.club));
    const near = twins.filter((r) => r.season >= b.season - 1 && r.season <= b.blockToYear && (r.blockToYear ?? r.season) <= b.blockToYear + 1);
    // le stesse presenze e gli stessi gol, in tutto o in una parte continua
    for (let i = 0; b.apps > 0 && i < near.length; i++) for (let j = i + 1; j <= near.length; j++) {
      const [a, g] = totals(near.slice(i, j));
      if (a === b.apps && g === (b.goals || 0)) return near.slice(i, j);
    }
    const rows = twins.filter((r) => r.blockToYear == null && r.apps > 0 && normClub(r.club) !== normClub(b.club));
    // le nostre righe coprono tutte le stagioni del blocco
    const has = new Set(rows.map((r) => r.season));
    let covered = true;
    for (let y = b.season; y < Math.max(b.season + 1, b.blockToYear); y++) if (!has.has(y)) covered = false;
    // o bastano da sole a spiegare il totale di quella riga di Wikipedia
    const own = line ? rows.filter((r) => r.season >= line.from - 1 && r.season <= line.to) : [];
    const explained = own.length > 0 && own[0].season <= b.season && totals(own)[0] >= b.apps;
    // tappa aperta ("2022–"): il totale arriva fino a oggi, ma il blocco copre solo il primo anno (Vydra)
    const open = line && line.from === line.to && line.to === b.blockToYear && rows.some((r) => r.season > line.to);
    if (explained || (covered && open) || (covered && (!line || totals(own)[0] >= 0.8 * b.apps))) return rows;
    return null;
  }

  function unifyClubs(rec) {
    const all = rec.seasonRecords || [];
    const clubs = [...new Set(all.map((r) => r.club).filter(Boolean))];
    let hit = false;
    const wiki = rec.wikiEntries;
    // Tra due grafie: prima quella con gli accenti, poi quella delle stagioni giocate ("1. FC Köln", non "1. Köln"), poi la più corta.
    const ours = new Set(all.filter((r) => !r.source && r.apps > 0).map((r) => r.club));
    const better = (x) => 2 * accents(x) + (ours.has(x) ? 1 : 0);
    const wikiTeams = Array.isArray(wiki) ? [...new Set(wiki.map((e) => e.team))] : [];
    const rename = new Map(), renameWiki = new Map();
    for (const a of clubs) {
      for (const b of clubs) {
        if (a === b || normClub(a) === normClub(b)) continue;
        const g = shared(same, a, b);
        if (g) {
          const inWiki = RENAMED.has(g) ? wikiTeams.filter((t) => shared(same, t, a) === g) : [];
          rename.set(normClub(a), inWiki.length === 1 ? inWiki[0] : g);
          hit = true;
        } else if (loose(a, b) && !rename.has(normClub(a))) {
          rename.set(normClub(a), [a, b].sort((x, y) => better(y) - better(x) || x.length - y.length || (x < y ? -1 : 1))[0]);
          hit = true;
        }
        else if (shared(maybe, a, b)) hit = true;
      }
    }
    for (const t of wikiTeams) {
      const twin = clubs.find((c) => normClub(c) === normClub(t)) || clubs.find((c) => shared(same, c, t) != null);
      if (!twin) continue;
      // Con la riserva dello stesso club in carriera, l'ordine delle nostre righe
      // è più preciso di quello di Wikipedia (Reijnders, AZ e Jong AZ).
      if (clubs.some((c) => isReserveOf(c, twin) || isReserveOf(twin, c))) continue;
      const to = rename.get(normClub(twin)) || twin;
      if (normClub(to) !== normClub(t)) renameWiki.set(t, to);
    }
    if (all.some(isWikiBlock)) hit = hit || all.some((b) => isWikiBlock(b) && all.some((r) => r !== b && r.apps > 0 && r.apps === b.apps && normClub(r.club) === normClub(b.club)));
    if (!hit && renameWiki.size === 0) return rec;
    const sorted = [...all].sort((x, y) => x.season - y.season);
    const drop = new Set(), added = [];
    const anySame = (x, y) => normClub(x) === normClub(y) || loose(x, y) || shared(same, x, y) != null || shared(maybe, x, y) != null;
    for (const b of hit ? sorted : []) {
      if (!isWikiBlock(b)) continue;
      const line = (wiki || []).find((e) => normClub(e.team) === normClub(b.club) && e.apps === b.apps && e.from <= b.season && e.to >= b.season);
      const twins = repeats(b, sorted.filter((r) => !drop.has(r)), anySame, line);
      if (!twins) continue;
      // Se il blocco cominciava prima, quegli anni non devono restare vuoti.
      const start = Math.min(...twins.map((r) => r.season));
      const busy = sorted.some((r) => r !== b && !drop.has(r) && r.season < start && (r.blockToYear ?? r.season) >= b.season);
      if (busy && start > b.season + 1) continue;
      drop.add(b);
      if (start > b.season && !busy) added.push({ season: b.season, club: twins[0].club, apps: 0, goals: 0 });
    }
    // La stessa stagione due volte, con due nomi: ne resta una (Lasagna, "Carpi" e "Athletic Carpi").
    for (const r of hit ? sorted : []) {
      if (r.blockToYear != null || drop.has(r)) continue;
      const copy = sorted.find((x) => x !== r && !drop.has(x) && x.blockToYear == null && x.season === r.season && x.apps > 0
        && x.apps === r.apps && (!x.goals || !r.goals || x.goals === r.goals) && normClub(x.club) !== normClub(r.club) && anySame(x.club, r.club));
      if (copy) drop.add((copy.league && !r.league) || (copy.goals && !r.goals) ? r : copy); // i gol a 0 possono essere un dato mancante (Belec)
    }
    const nameOf = (club) => (club && rename.get(normClub(club))) || club;
    return {
      ...rec,
      unified: hit,
      seasonRecords: all.filter((r) => !drop.has(r)).concat(added).map((r) => (r.club && rename.has(normClub(r.club)) ? { ...r, club: nameOf(r.club), renamed: true } : r)),
      wikiEntries: Array.isArray(wiki) ? wiki.map((e) => (renameWiki.has(e.team) ? { ...e, team: renameWiki.get(e.team) } : e)) : wiki
    };
  }

  // Nella stessa carriera un club si scrive sempre uguale ("Penarol" e "Peñarol").
  function sameSpelling(stints) {
    stints.forEach((s, i) => {
      const twins = stints.filter((x) => (normClub(x.club) === normClub(s.club) && !(sigla(x.club) && sigla(s.club) && sigla(x.club) !== sigla(s.club))) || loose(x.club, s.club));
      const best = twins.reduce((a, b) => (accents(b.club) > accents(a.club) || (accents(b.club) === accents(a.club) && (b.apps || 0) > (a.apps || 0)) ? b : a));
      s.showAs = best.club;
    });
    stints.forEach((s) => { s.club = shown[s.showAs] || s.showAs; delete s.showAs; });
    return stints;
  }

  // Tutti i nomi con cui può essere scritto un club, per cercarlo in altre fonti.
  const groups = SAME_CLUB.trim().split("\n").map((l) => l.split("|"));
  const namesOf = (club) => [...new Set([club, ...groups.filter((g) => g.some((n) => normClub(n) === normClub(club))).flat()])];

  return { unifyClubs, sameSpelling, isSame, namesOf };
}
