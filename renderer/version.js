// Zapéčená verze aplikace. Renderer ji ukáže hned (toolbar i
// Nastavení → Aktualizace), ještě než odpoví Electron/Capacitor
// bridge – a i když bridge na mobilu selže, verze je vždy vidět.
// Při bumpu verze aktualizovat spolu s kořenovým package.json;
// mobilní www kopii generuje mobile/scripts/sync-www.mjs přímo
// z package.json a shodu hlídá mobile/scripts/mobile-adapter.test.mjs.
window.PolyMindVersion = '1.5.17';
