// Collega il gioco a Google Play e App Store: definisce window.MANYSHIRTS_STORE
// (le funzioni sono descritte nel gioco, sopra "var Access"). build-www.mjs lo
// copia nell'app; il sito non lo carica.
(function(){
  "use strict";
  // Lo stesso id va dato all'acquisto in Play Console e in App Store Connect:
  // una tantum (Google), non consumabile (Apple).
  var PRODUCT = "manyshirts_unlock";
  var REDEEM_ANDROID = "https://play.google.com/redeem", REDEEM_IOS = "https://apps.apple.com/redeem";
  var cap = window.Capacitor;
  if (!cap || typeof cap.nativePromise !== "function") return;
  var android = cap.getPlatform() === "android";

  function shop(method, options){ return cap.nativePromise("NativePurchases", method, options || {}); }
  function wait(ms){ return new Promise(function(done){ setTimeout(done, ms); }); }
  // Lo store può non rispondere mai (senza rete, senza Play Store).
  function within(ms, promise){
    return Promise.race([promise, wait(ms).then(function(){ throw new Error("tempo scaduto"); })]);
  }

  // true/false solo se lo store ha risposto; altrimenti la Promise fallisce e il
  // gioco tiene lo stato che aveva: chi ha pagato gioca anche senza rete.
  function owned(){
    return within(10000, shop("getPurchases", { productType: "inapp", onlyCurrentEntitlements: true })).then(function(res){
      var mine = (res && res.purchases || []).filter(function(p){
        return p.productIdentifier === PRODUCT && !p.revocationDate &&
          (!android || String(p.purchaseState) === "1"); // 1 = pagato, 2 = in attesa
      })[0];
      if (!mine) return false;
      // I codici riscattati nel Play Store arrivano senza conferma: se l'app non
      // conferma entro 3 giorni Google annulla l'acquisto.
      if (android && mine.isAcknowledged === false) shop("acknowledgePurchase", { purchaseToken: mine.purchaseToken }).catch(function(){});
      return true;
    });
  }
  function ownedOrNull(){ return owned().catch(function(){ return null; }); }

  window.MANYSHIRTS_STORE = {
    isOwned: ownedOrNull,
    getPrice: function(){
      return shop("getProduct", { productIdentifier: PRODUCT, productType: "inapp" }).then(function(res){
        return res && res.product && res.product.priceString || null;
      });
    },
    buy: function(){
      return shop("purchaseProduct", { productIdentifier: PRODUCT, productType: "inapp", quantity: 1 }).then(owned).catch(function(err){
        // Già comprato, magari con un codice: lo store rifiuta, ma è suo.
        return ownedOrNull().then(function(v){
          if (v === true) return true;
          var why = String(err && err.code || "") + " " + String(err && err.message || err);
          return /cancel|pending/i.test(why) ? null : false; // annullato o in attesa: nessun errore
        });
      });
    },
    restore: function(){
      return shop("restorePurchases").then(function(){ return owned(); }).catch(function(){ return false; });
    },
    redeem: function(){
      // Su Android si va nel Play Store; al ritorno il gioco ricontrolla da solo.
      if (android){ location.href = REDEEM_ANDROID; return Promise.resolve(null); }
      return shop("presentOfferCodeRedeemSheet").then(function(){
        // L'acquisto può arrivare qualche secondo dopo la chiusura della finestra.
        return (function again(left){
          return ownedOrNull().then(function(v){ return v === true ? true : left ? wait(1500).then(function(){ return again(left - 1); }) : null; });
        })(5);
      }, function(){ location.href = REDEEM_IOS; return null; }); // iOS 15
    },
    loadTrial: function(){ return within(5000, cap.nativePromise("Memoria", "leggi", {})).then(function(r){ return r && r.testo || null; }); },
    saveTrial: function(text){ return cap.nativePromise("Memoria", "scrivi", { testo: text }); }
  };
})();
