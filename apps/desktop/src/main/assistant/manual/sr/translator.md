---
id: translator
title: Prevodilac
location: { module: translator }
keywords: [prevodilac, prevod, rečnik, reč, fraze, srpski, engleski]
---
Prevodilac prevodi tekst između 202 jezika, a ujedno je rečnik srpskog i engleskog i fraze za put — sve to radi bez mreže. Stranica ima dva jezička: „Prevod“ i „Traži reč“.

Kako se koristi:

1. „Traži reč“ traži u rečniku iz paketa `dictionary-sr-en`; pretraga i pogoci dolaze iz glavnog procesa, a „Skorašnje“ pamti poslednje tražene reči („Traži ponovo“ ih vraća, „Obriši listu“ briše spisak).
2. „Fraze za put“ dolaze iz paketa, po temama, na srpskom i engleskom. Ako paket ne nosi fraze, piše „Ovaj paket ne nosi fraze.“
3. „Prevod“ je prvi jezičak i otvara se prvi. Prevodi tekst na uređaju, bez interneta. Jezike biraju dva dugmeta iznad teksta: svako otvara spisak sa poljem „Traži jezik“ (traži po imenu, engleskom imenu ili kodu), skorašnjim jezicima i spiskom „Svi jezici“. Spisak izvornog jezika počinje sa „Otkrij jezik“, koji prepoznaje jezik teksta i prikazuje ga kao „Otkriveno: …“. Dugme „Zameni jezike“ menja jezike mestima. Tekst se kuca ili nalepljuje u polje „Tekst za prevod“, do 4000 znakova; prevod se pojavljuje ispod, pod „Prevod“, i kreće kada se kucanje pauzira. Kada je instalirano više od jednog modela, prekidač „Model“ bira između njih („600M“, „1.3B“ ili „3.3B“); veći modeli bolje prevode, ali sporije. Kada je cilj srpski, prekidač „Pismo“ bira „Latinica“ ili „Ćirilica“. „Kopiraj“ kopira prevod. Ako nijedan model nije instaliran, jezičak kaže „Model za prevod još nije instaliran“ i upućuje na karticu „Paketi sadržaja“.

Ograničenja: rečnik i modeli žive u paketima i dodaju se u Podešavanjima, na kartici „Paketi sadržaja“; ništa se ne prevodi preko interneta. U Podešavanjima, u kartici „Prevodilac“, biraju se „Smer na otvaranju“ („Automatski“, „Engleski → srpski“, „Srpski → engleski“) i koliko se skorašnjih reči pamti.

Na Windowsu je jezičku „Prevod“ potreban Microsoft Visual C++ Redistributable (x64), koji ne dolazi uz Nexus; ako nedostaje ili je zastareo, stranica to kaže, a „Otvori Microsoftovu stranicu za preuzimanje“ otvara u tvom pregledaču stranicu sa koje se preuzima.

Povezano: content-packs, wiki
