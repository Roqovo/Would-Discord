package xyz.would.discord

import android.content.Context
import android.content.SharedPreferences
import com.discord.api.message.MessageTypes
import com.discord.api.user.User
import com.discord.api.utcdatetime.UtcDateTime
import com.discord.models.message.Message
import com.discord.nullserializable.NullSerializable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/**
 * Local Anti-Delete (message preservation) store for Would Discord Android.
 * - Enabled by default so deleted messages stay visible in chat immediately.
 * - Persists deleted message IDs and a bounded preview log in private SharedPreferences.
 * - Never sends data anywhere off-device.
 */
object WouldDeletedMessages {
    data class DeletedRecord(
        val channelId: Long,
        val messageId: Long,
        val authorName: String,
        val content: String,
        val deletedAtMs: Long,
        val authorId: Long = 0L,
        val authorUsername: String = "",
        val authorAvatar: String? = null,
        val timestampMs: Long = 0L,
    )

    data class EditedRecord(
        val channelId: Long,
        val messageId: Long,
        val authorName: String,
        val oldContent: String,
        val newContent: String,
        val editedAtMs: Long,
    )

    val DELETED_MARKERS: List<Pair<String, String>> = listOf(
        "✕" to "Крестик",
        "🗑" to "Корзина",
        "⚠" to "Внимание",
        "⊘" to "Запрет",
        "удалено" to "Текст",
    )

    private const val PREFS = "would_deleted_messages"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_MARKER = "deleted_marker"
    private const val KEY_IDS = "deleted_ids"
    private const val KEY_EDITED_IDS = "edited_ids"
    private const val KEY_LOGS = "deleted_logs_json"
    private const val KEY_EDITS = "edited_logs_json"
    private const val MAX_PERSISTED_IDS = 2000
    private const val MAX_LOGS = 200
    private const val MAX_EDITS = 200
    private const val MAX_AUTHOR_LEN = 64
    private const val MAX_CONTENT_LEN = 500
    private const val DEFAULT_MARKER = "✕"

    @Volatile
    private var prefs: SharedPreferences? = null

    private val deletedIds = ConcurrentHashMap.newKeySet<Long>()
    private val editedIds = ConcurrentHashMap.newKeySet<Long>()
    private val _enabled = MutableStateFlow(true)
    val enabled: StateFlow<Boolean> = _enabled.asStateFlow()

    private val _marker = MutableStateFlow(DEFAULT_MARKER)
    val marker: StateFlow<String> = _marker.asStateFlow()

    private val _logs = MutableStateFlow<List<DeletedRecord>>(emptyList())
    val logs: StateFlow<List<DeletedRecord>> = _logs.asStateFlow()

    private val _edits = MutableStateFlow<List<EditedRecord>>(emptyList())
    val edits: StateFlow<List<EditedRecord>> = _edits.asStateFlow()

    @Synchronized
    fun init(context: Context) {
        val sp = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs = sp
        _enabled.value = sp.getBoolean(KEY_ENABLED, true)
        val savedMarker = sp.getString(KEY_MARKER, DEFAULT_MARKER).orEmpty().trim()
        _marker.value = if (savedMarker.isNotEmpty()) savedMarker.take(12) else DEFAULT_MARKER

        deletedIds.clear()
        val rawIds = sp.getString(KEY_IDS, null).orEmpty()
        if (rawIds.isNotBlank()) {
            rawIds.split(',').forEach { token ->
                token.trim().toLongOrNull()?.let { deletedIds.add(it) }
            }
        }
        editedIds.clear()
        val rawEditedIds = sp.getString(KEY_EDITED_IDS, null).orEmpty()
        if (rawEditedIds.isNotBlank()) {
            rawEditedIds.split(',').forEach { token ->
                token.trim().toLongOrNull()?.let { editedIds.add(it) }
            }
        }
        _logs.value = decodeLogs(sp.getString(KEY_LOGS, null))
        _edits.value = decodeEdits(sp.getString(KEY_EDITS, null))
        _edits.value.forEach { editedIds.add(it.messageId) }
    }

    fun isEnabled(): Boolean = _enabled.value

    fun getMarker(): String = _marker.value

    @Synchronized
    fun setMarker(value: String) {
        val clean = value.trim().take(12).ifEmpty { DEFAULT_MARKER }
        _marker.value = clean
        prefs?.edit()?.putString(KEY_MARKER, clean)?.commit()
    }

    @Synchronized
    fun setEnabled(value: Boolean) {
        _enabled.value = value
        prefs?.edit()?.putBoolean(KEY_ENABLED, value)?.commit()
    }

    fun isDeleted(messageId: Long): Boolean = deletedIds.contains(messageId)

    fun isEdited(messageId: Long): Boolean = editedIds.contains(messageId)

    fun latestEdit(messageId: Long): EditedRecord? = _edits.value.firstOrNull { it.messageId == messageId }

    @Synchronized
    fun markDeleted(
        channelId: Long,
        messageId: Long,
        authorName: String,
        content: String,
        authorId: Long = 0L,
        authorUsername: String = "",
        authorAvatar: String? = null,
        timestampMs: Long = 0L,
    ) {
        if (messageId <= 0L) return
        val wasNew = deletedIds.add(messageId)
        if (!wasNew) return

        val safeAuthor = WouldSecurity.clampText(authorName, MAX_AUTHOR_LEN).ifEmpty { "Пользователь" }
        val safeUsername = WouldSecurity.clampText(authorUsername, MAX_AUTHOR_LEN).ifEmpty { safeAuthor }
        val safeAvatar = authorAvatar?.trim()?.take(128)?.takeIf { it.isNotEmpty() }
        val safeContent = content.trim().take(MAX_CONTENT_LEN)
        val nowMs = System.currentTimeMillis()
        val record = DeletedRecord(
            channelId = channelId,
            messageId = messageId,
            authorName = safeAuthor,
            content = safeContent,
            deletedAtMs = nowMs,
            authorId = authorId,
            authorUsername = safeUsername,
            authorAvatar = safeAvatar,
            timestampMs = if (timestampMs > 0L) timestampMs else nowMs,
        )
        val nextLogs = (listOf(record) + _logs.value).take(MAX_LOGS)
        _logs.value = nextLogs
        persist(nextLogs)
    }

    /**
     * Reconstructs saved deleted messages belonging to [channelId] that are missing from a newly
     * loaded server chunk so they remain visible inside the chat timeline even after app restarts.
     */
    fun deletedMessagesForChunk(
        channelId: Long,
        existingMessages: List<Message>,
        isInitial: Boolean,
        isPresent: Boolean,
    ): List<Message> {
        if (!isEnabled()) return emptyList()
        val currentLogs = _logs.value
        if (currentLogs.isEmpty()) return emptyList()

        val existingIds = existingMessages.mapTo(HashSet(existingMessages.size)) { it.id }
        val minId = existingMessages.minOfOrNull { it.id } ?: 0L
        val maxId = existingMessages.maxOfOrNull { it.id } ?: Long.MAX_VALUE

        return currentLogs
            .asSequence()
            .filter { rec ->
                rec.channelId == channelId &&
                    rec.messageId !in existingIds &&
                    when {
                        existingMessages.isEmpty() -> isInitial
                        isPresent -> rec.messageId >= minId
                        else -> rec.messageId in minId..maxId
                    }
            }
            .map { rec ->
                val user = User(
                    id = rec.authorId,
                    username = rec.authorUsername.ifEmpty { rec.authorName },
                    globalName = rec.authorName,
                    avatar = rec.authorAvatar?.let { NullSerializable.Value(it) },
                )
                Message(
                    id = rec.messageId,
                    channelId = rec.channelId,
                    author = user,
                    content = rec.content.ifBlank { "[удалено · без текста / вложение]" },
                    timestamp = UtcDateTime(if (rec.timestampMs > 0L) rec.timestampMs else rec.deletedAtMs),
                    type = MessageTypes.DEFAULT,
                )
            }
            .toList()
    }

    @Synchronized
    fun markEdited(channelId: Long, messageId: Long, authorName: String, oldContent: String, newContent: String) {
        if (messageId <= 0L) return
        val oldTrim = oldContent.trim().take(MAX_CONTENT_LEN)
        val newTrim = newContent.trim().take(MAX_CONTENT_LEN)
        if (oldTrim.isEmpty() || oldTrim == newTrim) return

        val safeAuthor = WouldSecurity.clampText(authorName, MAX_AUTHOR_LEN).ifEmpty { "Пользователь" }
        val record = EditedRecord(
            channelId = channelId,
            messageId = messageId,
            authorName = safeAuthor,
            oldContent = oldTrim,
            newContent = newTrim,
            editedAtMs = System.currentTimeMillis(),
        )
        editedIds.add(messageId)
        val nextEdits = (listOf(record) + _edits.value).take(MAX_EDITS)
        _edits.value = nextEdits
        persistEdits(nextEdits)
    }

    @Synchronized
    fun clearAll() {
        deletedIds.clear()
        editedIds.clear()
        _logs.value = emptyList()
        _edits.value = emptyList()
        prefs?.edit()?.remove(KEY_IDS)?.remove(KEY_EDITED_IDS)?.remove(KEY_LOGS)?.remove(KEY_EDITS)?.commit()
    }

    private fun persistEdits(currentEdits: List<EditedRecord>) {
        val editIdList = if (editedIds.size > MAX_PERSISTED_IDS) {
            val trimmed = editedIds.toList().sorted().takeLast(MAX_PERSISTED_IDS)
            editedIds.clear()
            editedIds.addAll(trimmed)
            trimmed
        } else {
            editedIds.toList().sorted()
        }
        val arr = JSONArray()
        currentEdits.forEach { rec ->
            arr.put(
                JSONObject().apply {
                    put("c", rec.channelId)
                    put("m", rec.messageId)
                    put("a", rec.authorName)
                    put("o", rec.oldContent)
                    put("n", rec.newContent)
                    put("d", rec.editedAtMs)
                },
            )
        }
        prefs?.edit()
            ?.putString(KEY_EDITED_IDS, editIdList.joinToString(","))
            ?.putString(KEY_EDITS, arr.toString())
            ?.commit()
    }

    private fun decodeEdits(raw: String?): List<EditedRecord> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            val list = ArrayList<EditedRecord>(arr.length().coerceAtMost(MAX_EDITS))
            for (i in 0 until arr.length().coerceAtMost(MAX_EDITS)) {
                val obj = arr.optJSONObject(i) ?: continue
                val msgId = obj.optLong("m", 0L)
                if (msgId <= 0L) continue
                list.add(
                    EditedRecord(
                        channelId = obj.optLong("c", 0L),
                        messageId = msgId,
                        authorName = WouldSecurity.clampText(obj.optString("a"), MAX_AUTHOR_LEN).ifEmpty { "Пользователь" },
                        oldContent = obj.optString("o").take(MAX_CONTENT_LEN),
                        newContent = obj.optString("n").take(MAX_CONTENT_LEN),
                        editedAtMs = obj.optLong("d", 0L),
                    ),
                )
            }
            list
        }.getOrDefault(emptyList())
    }

    private fun persist(currentLogs: List<DeletedRecord>) {
        val idList = if (deletedIds.size > MAX_PERSISTED_IDS) {
            val trimmed = deletedIds.toList().sorted().takeLast(MAX_PERSISTED_IDS)
            deletedIds.clear()
            deletedIds.addAll(trimmed)
            trimmed
        } else {
            deletedIds.toList().sorted()
        }
        val arr = JSONArray()
        currentLogs.forEach { rec ->
            arr.put(
                JSONObject().apply {
                    put("c", rec.channelId)
                    put("m", rec.messageId)
                    put("a", rec.authorName)
                    put("t", rec.content)
                    put("d", rec.deletedAtMs)
                    if (rec.authorId > 0L) put("ai", rec.authorId)
                    if (rec.authorUsername.isNotEmpty()) put("au", rec.authorUsername)
                    if (!rec.authorAvatar.isNullOrEmpty()) put("av", rec.authorAvatar)
                    if (rec.timestampMs > 0L) put("ts", rec.timestampMs)
                },
            )
        }
        prefs?.edit()
            ?.putString(KEY_IDS, idList.joinToString(","))
            ?.putString(KEY_LOGS, arr.toString())
            ?.commit()
    }

    private fun decodeLogs(raw: String?): List<DeletedRecord> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            val list = ArrayList<DeletedRecord>(arr.length().coerceAtMost(MAX_LOGS))
            for (i in 0 until arr.length().coerceAtMost(MAX_LOGS)) {
                val obj = arr.optJSONObject(i) ?: continue
                val msgId = obj.optLong("m", 0L)
                if (msgId <= 0L) continue
                val deletedAt = obj.optLong("d", 0L)
                list.add(
                    DeletedRecord(
                        channelId = obj.optLong("c", 0L),
                        messageId = msgId,
                        authorName = WouldSecurity.clampText(obj.optString("a"), MAX_AUTHOR_LEN).ifEmpty { "Пользователь" },
                        content = obj.optString("t").take(MAX_CONTENT_LEN),
                        deletedAtMs = deletedAt,
                        authorId = obj.optLong("ai", 0L),
                        authorUsername = WouldSecurity.clampText(obj.optString("au"), MAX_AUTHOR_LEN),
                        authorAvatar = obj.optString("av").takeIf { it.isNotBlank() }?.take(128),
                        timestampMs = obj.optLong("ts", deletedAt),
                    ),
                )
            }
            list
        }.getOrDefault(emptyList())
    }
}
