use std::io::Cursor;
use std::path::Path;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;

use crate::git::FileSideData;
use crate::models::{ImageDiffDetail, ImageSideInfo};

pub const MAX_INLINE_IMAGE_BYTES: usize = 10 * 1024 * 1024;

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
    cleaned
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v > 0.0 && *v <= u32::MAX as f64)
        .map(|v| v.round() as u32)
}

fn extract_svg_attr<'a>(tag: &'a str, attr: &str) -> Option<&'a str> {
    let patterns = [format!("{attr}=\""), format!("{attr}='")];
    let bytes = tag.as_bytes();
    for pat in &patterns {
        let quote = pat.chars().last().unwrap();
        let mut search_from = 0usize;
        while let Some(rel) = tag[search_from..].find(pat.as_str()) {
            let pos = search_from + rel;
            let preceded_by_ws = pos > 0 && bytes[pos - 1].is_ascii_whitespace();
            let value_start = pos + pat.len();
            if preceded_by_ws {
                let rest = &tag[value_start..];
                if let Some(end) = rest.find(quote) {
                    return Some(&rest[..end]);
                }
            }
            search_from = value_start;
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
        if nums.len() == 4
            && nums[2].is_finite()
            && nums[3].is_finite()
            && nums[2] > 0.0
            && nums[3] > 0.0
            && nums[2] <= u32::MAX as f64
            && nums[3] <= u32::MAX as f64
        {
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

    if bytes.len() > MAX_INLINE_IMAGE_BYTES {
        return Some(ImageSideInfo {
            data_url: String::new(),
            format,
            width,
            height,
            size_bytes: bytes.len(),
            is_too_large: true,
        });
    }

    let data_url = format!("data:{mime};base64,{}", BASE64.encode(bytes));
    Some(ImageSideInfo {
        data_url,
        format,
        width,
        height,
        size_bytes: bytes.len(),
        is_too_large: false,
    })
}

fn build_side_from_data(path: &str, data: &FileSideData) -> Option<ImageSideInfo> {
    match data {
        FileSideData::Loaded(bytes) => build_side(path, bytes),
        FileSideData::Oversized { size_bytes, .. } => {
            if *size_bytes == 0 {
                return None;
            }
            let (_, format) = mime_and_format(path);
            Some(ImageSideInfo {
                data_url: String::new(),
                format,
                width: None,
                height: None,
                size_bytes: *size_bytes,
                is_too_large: true,
            })
        }
    }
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

pub fn build_image_diff_from_sides(
    path: &str,
    before: &FileSideData,
    after: &FileSideData,
    can_show_since_last_review: bool,
    is_showing_since_last_review: bool,
) -> ImageDiffDetail {
    let before_info = build_side_from_data(path, before);
    let after_info = build_side_from_data(path, after);
    let size_delta_bytes = after.size_bytes() as i64 - before.size_bytes() as i64;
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

    #[test]
    fn ignores_suffix_attribute_names_and_non_finite_svg_dimensions() {
        let icon = br#"<svg xmlns="http://www.w3.org/2000/svg" stroke-width="2" width="24" height="24" viewBox="0 0 24 24"></svg>"#;
        let diff = build_image_diff("icon.svg", b"", icon, false, false);
        let after = diff.after.unwrap();
        assert_eq!(after.width, Some(24));
        assert_eq!(after.height, Some(24));

        let inf_svg = br#"<svg width="inf" height="24"></svg>"#;
        let inf_diff = build_image_diff("inf.svg", b"", inf_svg, false, false);
        let inf_after = inf_diff.after.unwrap();
        assert_eq!(inf_after.width, None);
        assert_eq!(inf_after.height, Some(24));
    }

    #[test]
    fn caps_oversized_images_without_inline_base64() {
        let oversized = FileSideData::Oversized {
            size_bytes: MAX_INLINE_IMAGE_BYTES + 1024,
            stamp: "blob:abc:123".into(),
        };
        let empty = FileSideData::Loaded(Vec::new());
        let diff = build_image_diff_from_sides("hero.png", &empty, &oversized, false, false);
        assert!(diff.before.is_none());
        let after = diff.after.unwrap();
        assert!(after.is_too_large);
        assert!(after.data_url.is_empty());
        assert_eq!(after.format, "PNG");
        assert_eq!(after.size_bytes, MAX_INLINE_IMAGE_BYTES + 1024);

        let loaded_too_big = vec![0u8; MAX_INLINE_IMAGE_BYTES + 1];
        let diff2 = build_image_diff("huge.webp", b"", &loaded_too_big, false, false);
        let after2 = diff2.after.unwrap();
        assert!(after2.is_too_large);
        assert!(after2.data_url.is_empty());
        assert_eq!(after2.format, "WebP");
    }
}
