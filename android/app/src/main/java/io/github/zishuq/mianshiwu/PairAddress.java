package io.github.zishuq.mianshiwu;

import java.net.URI;

final class PairAddress {
    private PairAddress() {}

    static URI parse(String raw) {
        String input = raw.trim();
        URI uri = URI.create(input.contains("://") ? input : "http://" + input);
        if (!"http".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null ||
                uri.getPort() < 1 || uri.getPort() > 65535 || uri.getRawUserInfo() != null ||
                uri.getRawQuery() != null || uri.getRawFragment() != null ||
                !(uri.getRawPath().isEmpty() || "/".equals(uri.getRawPath()))) {
            throw new IllegalArgumentException("address");
        }
        String[] parts = uri.getHost().split("\\.");
        if (parts.length != 4) throw new IllegalArgumentException("IPv4 required");
        int[] numbers = new int[4];
        for (int i = 0; i < 4; i++) {
            if (!parts[i].matches("0|[1-9][0-9]{0,2}")) throw new IllegalArgumentException("IPv4");
            numbers[i] = Integer.parseInt(parts[i]);
            if (numbers[i] > 255) throw new IllegalArgumentException("IPv4");
        }
        int first = numbers[0], second = numbers[1];
        boolean lan = first == 10 || (first == 172 && second >= 16 && second <= 31)
                || (first == 192 && second == 168) || (first == 169 && second == 254);
        if (!lan) throw new IllegalArgumentException("LAN required");
        return URI.create("http://" + uri.getHost() + ":" + uri.getPort() + "/");
    }
}
