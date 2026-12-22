use std::io::Cursor;
use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;

use crate::models::{ImageDiffDetail, ImageSideInfo};

pub fn is_image_path(path: &str) -> bool {
    let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "svg" | "avif" | "bmp" | "ico"
    )
}

fn mime_and_format(path: &str) -> (&'static str, String) {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => ("image/png", "PNG".to_string()),
        "jpg" | "jpeg" => ("image/jpeg", "JPEG".to_string()),
        "webp" => ("image/webp", "WebP".to_string()),
        "gif" => ("image/gif", "GIF".to_string()),
        "svg" => ("image/svg+xml", "SVG".to_string()),
        "avif" => ("image/avif", "AVIF".to_string()),
        "bmp" => ("image/bmp", "BMP".to_string()),
        "ico" => ("image/x-icon", "ICO".to_string()),
        other => ("application/octet-stream", other.to_uppercase()),
    }
}

fn parse_svg_number(raw: &str) -> Option<u32> {
    let cleaned = raw
        .trim()
        .trim_end_matches("px")
        .trim_end_matches("pt")
        .trim();
    cleaned.parse::<f64>().ok().filter(|v| *v > 0.0).map(|v| v.round() as u32)
}

fn extract_svg_attr<'a>(tag: &'a str, attr: &str) -> Option<&'a str> {
    let patterns = [format!("{attr}=\""), format!("{attr}='")];
    for pat in &patterns {
        if let Some(pos) = tag.find(pat.as_str()) {
            let rest = &tag[pos + pat.len()..];
            let quote = pat.chars().last().unwrap();
            if let Some(end) = rest.find(quote) {
                return Some(&rest[..end]);
            }
        }
    }
    None
}

fn parse_svg_dimensions(bytes: &[u8]) -> (Option<u32>, Option<u32>) {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return (None, None);
    };
    let Some(svg_start) = text.find("<svg") else {
        return (None, None);
    };
    let rest = &text[svg_start..];
    let Some(tag_end) = rest.find('>') else {
        return (None, None);
    };
    let tag = &rest[..tag_end];

    let width = extract_svg_attr(tag, "width").and_then(parse_svg_number);
    let height = extract_svg_attr(tag, "height").and_then(parse_svg_number);
    if width.is_some() && height.is_some() {
        return (width, height);
    }
    if let Some(vb) = extract_svg_attr(tag, "viewBox") {
        let nums: Vec<f64> = vb
            .split(|c: char| c.is_whitespace() || c == ',')
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<f64>().ok())
            .collect();
        if nums.len() == 4 && nums[2] > 0.0 && nums[3] > 0.0 {
            return (
                width.or(Some(nums[2].round() as u32)),
                height.or(Some(nums[3].round() as u32)),
            );
        }
    }
    (width, height)
}

fn build_side(path: &str, bytes: &[u8]) -> Option<ImageSideInfo> {
    if bytes.is_empty() {
        return None;
    }
    let (mime, format) = mime_and_format(path);
    let (width, height) = if format == "SVG" {
        parse_svg_dimensions(bytes)
    } else {
        image::ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .ok()
            .and_then(|reader| reader.into_dimensions().ok())
            .map(|(w, h)| (Some(w), Some(h)))
            .unwrap_or((None, None))
    };

    let data_url = format!("data:{mime};base64,{}", BASE64.encode(bytes));
    Some(ImageSideInfo {
        data_url,
        format,
        width,
        height,
        size_bytes: bytes.len(),
    })
}

pub fn build_image_diff(
    path: &str,
    before: &[u8],
    after: &[u8],
    can_show_since_last_review: bool,
    is_showing_since_last_review: bool,
) -> ImageDiffDetail {
    let before_info = build_side(path, before);
    let after_info = build_side(path, after);
    let size_delta_bytes = after.len() as i64 - before.len() as i64;
    ImageDiffDetail {
        path: path.to_string(),
        before: before_info,
        after: after_info,
        size_delta_bytes,
        can_show_since_last_review,
        is_showing_since_last_review,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_svg_and_png_dimensions() {
        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"></svg>"#;
        let diff = build_image_diff("logo.svg", b"", svg, false, false);
        assert!(diff.before.is_none());
        let after = diff.after.unwrap();
        assert_eq!(after.format, "SVG");
        assert_eq!(after.width, Some(120));
        assert_eq!(after.height, Some(80));
        assert_eq!(diff.size_delta_bytes, svg.len() as i64);

        // Minimal valid 1x1 PNG
        let png_bytes: &[u8] = &[
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89,
            0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54,
            0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01,
            0x0D, 0x0A, 0x2D, 0xB4,
            0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44,
            0xAE, 0x42, 0x60, 0x82,
        ];
        let png_diff = build_image_diff("pixel.png", png_bytes, png_bytes, false, false);
        let after_png = png_diff.after.unwrap();
        assert_eq!(after_png.width, Some(1));
        assert_eq!(after_png.height, Some(1));
        assert_eq!(after_png.format, "PNG");
        assert_eq!(png_diff.size_delta_bytes, 0);
    }
}
