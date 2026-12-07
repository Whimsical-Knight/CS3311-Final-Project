import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Map;

public final class MailgunApiSmoke {
    private static final String DEFAULT_DOMAIN =
        "sandbox75289fbccc064c2fab99f2b7ce9dd8b7.mailgun.org";
    private static final String DEFAULT_RECIPIENT = "annabalken@isu.edu";

    private MailgunApiSmoke() {
    }

    public static void main(String[] args) throws IOException, InterruptedException {
        if (!"send".equals(System.getenv("MAILGUN_SEND_CONFIRMATION"))) {
            throw new IllegalStateException(
                "Set MAILGUN_SEND_CONFIRMATION=send to authorize sending a real email."
            );
        }

        String apiKey = requiredEnvironmentVariable("MAILGUN_API_KEY");
        String domain = environmentVariableOrDefault("MAILGUN_DOMAIN", DEFAULT_DOMAIN);
        String recipient = environmentVariableOrDefault("MAILGUN_TEST_TO", DEFAULT_RECIPIENT);
        if (!domain.matches("[A-Za-z0-9][A-Za-z0-9.-]*\\.mailgun\\.org")) {
            throw new IllegalArgumentException("MAILGUN_DOMAIN must be a Mailgun domain.");
        }

        String sender = "Mailgun Sandbox <postmaster@" + domain + ">";
        String form = form(Map.of(
            "from", sender,
            "to", recipient,
            "subject", "Mailgun sandbox delivery test",
            "text", "This message confirms that the Mailgun sandbox can deliver email."
        ));
        String credentials = Base64.getEncoder().encodeToString(
            ("api:" + apiKey).getBytes(StandardCharsets.UTF_8)
        );
        HttpRequest request = HttpRequest.newBuilder()
            .uri(URI.create("https://api.mailgun.net/v3/" + domain + "/messages"))
            .header("Authorization", "Basic " + credentials)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .POST(HttpRequest.BodyPublishers.ofString(form))
            .build();

        HttpResponse<String> response = HttpClient.newHttpClient().send(
            request,
            HttpResponse.BodyHandlers.ofString()
        );
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw new IllegalStateException(
                "Mailgun rejected the message (HTTP " + response.statusCode() + "): "
                    + response.body()
            );
        }
        System.out.println("Mailgun accepted the test message: " + response.body());
    }

    private static String requiredEnvironmentVariable(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) {
            throw new IllegalStateException(name + " must be set in the environment.");
        }
        return value;
    }

    private static String environmentVariableOrDefault(String name, String defaultValue) {
        String value = System.getenv(name);
        return value == null || value.isBlank() ? defaultValue : value;
    }

    private static String form(Map<String, String> fields) {
        return fields.entrySet().stream()
            .map(entry -> encode(entry.getKey()) + "=" + encode(entry.getValue()))
            .reduce((first, second) -> first + "&" + second)
            .orElseThrow();
    }

    private static String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }
}
