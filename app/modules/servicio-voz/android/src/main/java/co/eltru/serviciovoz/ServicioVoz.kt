package co.eltru.serviciovoz

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

class ServicioVoz : Service() {
  companion object {
    const val TEXTO = "texto"
    private const val CANAL = "voz-de-la-mesa"
    private const val ID = 5120
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val texto = intent?.getStringExtra(TEXTO) ?: "En la voz de la mesa"
    val gestor = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      gestor.createNotificationChannel(NotificationChannel(CANAL, "Voz de la mesa", NotificationManager.IMPORTANCE_LOW))
    }
    val abrir = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val aviso = NotificationCompat.Builder(this, CANAL)
      .setContentTitle(texto)
      // El ícono de la app es adaptativo y no sirve en la barra de estado; el micrófono del sistema, sí.
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setOngoing(true)
      .setContentIntent(abrir)
      .build()
    val tipo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
    ServiceCompat.startForeground(this, ID, aviso, tipo)
    return START_NOT_STICKY
  }
}
