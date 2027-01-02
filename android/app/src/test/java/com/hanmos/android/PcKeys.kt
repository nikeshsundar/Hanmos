package com.hanmos.android

import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import javax.net.ssl.KeyManager
import javax.net.ssl.KeyManagerFactory

/** A certificate like the one every PC makes for itself, see src/main/cert.ts. */
class PcKeys private constructor() {
    private val store = File.createTempFile("hanmos", ".p12").let { file ->
        file.delete()
        val tool = File(System.getProperty("java.home"), "bin/keytool").path
        val made = ProcessBuilder(tool, "-genkeypair", "-alias", "pc", "-keyalg", "EC", "-groupname", "secp256r1", "-dname", "CN=Hanmos", "-storetype", "PKCS12", "-keystore", file.path, "-storepass", "nobody").redirectErrorStream(true).start()
        check(made.waitFor() == 0) { made.inputStream.readBytes().decodeToString() }
        KeyStore.getInstance("PKCS12").apply { file.inputStream().use { load(it, "nobody".toCharArray()) } }.also { file.delete() }
    }
    val managers: Array<KeyManager> = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, "nobody".toCharArray()) }.keyManagers
    val pin = letters64(MessageDigest.getInstance("SHA-256").digest(store.getCertificate("pc").encoded))

    companion object {
        val mine by lazy { PcKeys() }
        val other by lazy { PcKeys() }
    }
}

/** Gives nothing. A text does not ask it. */
object Nobody : android.content.ContentResolver(null)
