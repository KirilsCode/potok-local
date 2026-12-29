#if DEBUG
import SwiftUI

struct DemoSettings: View {
    @ObservedObject var controller: DemoController
    @State private var confirming = false
    @State private var session = UUID()
    @State private var success: Bool?
    private var ru: Bool { controller.locale.language.languageCode?.identifier == "ru" }

    var body: some View {
        Form {
            Picker(ru ? "Язык сеанса" : "Session language", selection: $controller.language) {
                Text(ru ? "Системный" : "System").tag("")
                Text("Русский").tag("ru")
                Text("English").tag("en")
            }
            Text(ru ? "Временный профиль демо. Аккаунты не подключены."
                    : "Temporary demo profile. No accounts connected.")
            Button(ru ? "Сбросить демо…" : "Reset demo…", role: .destructive) {
                session = controller.session
                success = nil
                confirming = true
            }
            .disabled(!controller.canReset)
            .alert(ru ? "Сбросить демо?" : "Reset demo?", isPresented: $confirming) {
                Button(ru ? "Сбросить" : "Reset", role: .destructive) {
                    let expected = session
                    Task { success = await controller.reset(session: expected) }
                }
                Button(ru ? "Отмена" : "Cancel", role: .cancel) {}
            } message: {
                Text(ru ? "Движок остановится. История, кэш, выбор и настройки демо будут удалены. Экспортированные файлы сохранятся."
                        : "The engine will stop. Demo history, cache, selections and settings will be deleted. Exported files will remain.")
            }
            if !controller.canReset {
                Text(ru ? "Дождитесь завершения операции." : "Wait for the operation to finish.")
            } else if let success {
                Text(success ? (ru ? "Демо сброшено" : "Demo reset")
                     : (ru ? "Сброс не выполнен" : "Reset failed"))
            }
        }
        .onChange(of: controller.state) { if $0 == .starting { success = nil } }
        .padding().frame(width: 430)
    }
}
#endif
