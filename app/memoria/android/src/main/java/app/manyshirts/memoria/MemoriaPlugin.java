package app.manyshirts.memoria;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.blockstore.Blockstore;
import com.google.android.gms.auth.blockstore.BlockstoreClient;
import com.google.android.gms.auth.blockstore.RetrieveBytesRequest;
import com.google.android.gms.auth.blockstore.RetrieveBytesResponse;
import com.google.android.gms.auth.blockstore.StoreBytesData;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

// Il testo sta in Block Store (Google Play services): resta dopo una
// disinstallazione se sul telefono è attivo il backup di Google.
@CapacitorPlugin(name = "Memoria")
public class MemoriaPlugin extends Plugin {

    private static final String CHIAVE = "app.manyshirts.game.prova";

    private BlockstoreClient client() {
        return Blockstore.getClient(getContext());
    }

    @PluginMethod
    public void leggi(PluginCall call) {
        RetrieveBytesRequest richiesta = new RetrieveBytesRequest.Builder().setKeys(Collections.singletonList(CHIAVE)).build();
        client()
            .retrieveBytes(richiesta)
            .addOnSuccessListener((risposta) -> {
                RetrieveBytesResponse.BlockstoreData dato = risposta.getBlockstoreDataMap().get(CHIAVE);
                JSObject esito = new JSObject();
                if (dato != null) esito.put("testo", new String(dato.getBytes(), StandardCharsets.UTF_8));
                call.resolve(esito);
            })
            .addOnFailureListener((e) -> call.reject("Block Store non leggibile: " + e.getMessage()));
    }

    @PluginMethod
    public void scrivi(PluginCall call) {
        String testo = call.getString("testo");
        if (testo == null) {
            call.reject("Manca il testo");
            return;
        }
        StoreBytesData dati = new StoreBytesData.Builder().setKey(CHIAVE).setBytes(testo.getBytes(StandardCharsets.UTF_8)).build();
        client()
            .storeBytes(dati)
            .addOnSuccessListener((n) -> call.resolve())
            .addOnFailureListener((e) -> call.reject("Block Store non scrivibile: " + e.getMessage()));
    }
}
