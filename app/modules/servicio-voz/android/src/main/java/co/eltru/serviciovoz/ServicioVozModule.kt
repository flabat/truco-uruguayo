package co.eltru.serviciovoz

import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Un servicio en primer plano de tipo micrófono mientras dura la voz propia (app/src/voz/sala.ts).
class ServicioVozModule : Module() {
  private val contexto: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("ServicioVoz")

    AsyncFunction("iniciar") { texto: String ->
      val intent = Intent(contexto, ServicioVoz::class.java).putExtra(ServicioVoz.TEXTO, texto)
      ContextCompat.startForegroundService(contexto, intent)
    }

    AsyncFunction("detener") {
      contexto.stopService(Intent(contexto, ServicioVoz::class.java))
    }
  }
}
