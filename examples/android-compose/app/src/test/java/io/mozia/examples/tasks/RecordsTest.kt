package io.mozia.examples.tasks

import com.google.gson.Gson
import io.mozia.sdk.MoziaRecord
import org.junit.Assert.assertEquals
import org.junit.Test

class RecordsTest {
    // Gson, as the SDK decodes records: a missing `data` is left null in the non-null property.
    private fun decode(json: String): MoziaRecord = Gson().fromJson(json, MoziaRecord::class.java)

    private val stamps = """"created_at":"2026-11-29T10:00:00.000000Z","updated_at":"2026-11-29T10:00:00.000000Z""""

    @Test fun aReadableRecordBecomesATask() {
        val record = decode("""{"id":5,"collection_id":7,"data":{"title":"Buy milk","done":true},$stamps}""")
        assertEquals(Task(5, "Buy milk", true), record.toTask())
    }

    @Test fun aWriteReceiptDoesNotCrashAndKeepsWhatTheAppSent() {
        val receipt = decode("""{"id":5,"app_id":1,"collection_id":7,"readable":false,$stamps}""")
        assertEquals(emptyMap<String, Any?>(), receipt.fieldsOrEmpty())
        assertEquals(Task(5, "", false), receipt.toTask())
        assertEquals(Task(5, "Renamed", true), receipt.toTask(sent = Task(5, "Renamed", true)))
    }

    @Test fun aWriteAnswerWithTheStoredRecordUsesCoresValues() {
        val record = decode("""{"id":5,"collection_id":7,"data":{"title":"Renamed","done":true},$stamps}""")
        assertEquals(Task(5, "Renamed", true), record.toTask(sent = Task(5, "Renamed", false)))
    }

    @Test fun anEmptyListDataReadsAsNoFields() {
        // Core sends `[]` when every field is hidden from the caller; Gson's map adapter accepts it.
        val record = decode("""{"id":5,"collection_id":7,"data":[],$stamps}""")
        assertEquals(Task(5, "", false), record.toTask())
    }
}
