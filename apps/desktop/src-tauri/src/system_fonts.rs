use std::collections::BTreeSet;

const BOLD_WEIGHT: u16 = 600;
const CJK_CODE_PAGES: u32 = 0b11_1110 << 16;

pub(crate) struct ListedFace {
    name: String,
    weight: u16,
    is_cjk: bool,
}

pub(crate) fn offered_families<I>(faces: I) -> Vec<String>
where
    I: IntoIterator<Item = ListedFace>,
{
    let mut names: BTreeSet<String> = BTreeSet::new();
    let mut offered: BTreeSet<String> = BTreeSet::new();
    for face in faces {
        let name = face.name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        if face.weight >= BOLD_WEIGHT || face.is_cjk {
            offered.insert(name.to_lowercase());
        }
        names.insert(name);
    }
    let mut families: Vec<String> = names
        .into_iter()
        .filter(|name| offered.contains(&name.to_lowercase()))
        .collect();
    families.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| a.cmp(b)));
    families
}

fn be_u16(data: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(data.get(at..at + 2)?.try_into().ok()?))
}

fn be_u32(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

fn find_table(data: &[u8], face_index: u32, tag: &[u8; 4]) -> Option<usize> {
    let directory = if data.get(..4)? == b"ttcf" {
        be_u32(data, 12 + 4 * face_index as usize)? as usize
    } else {
        0
    };
    let table_count = be_u16(data, directory + 4)? as usize;
    for index in 0..table_count {
        let record = directory + 12 + 16 * index;
        if data.get(record..record + 4)? == tag {
            return Some(be_u32(data, record + 8)? as usize);
        }
    }
    None
}

fn declares_cjk_code_page(data: &[u8], face_index: u32) -> Option<bool> {
    let os2 = find_table(data, face_index, b"OS/2")?;
    if be_u16(data, os2)? == 0 {
        return None;
    }
    Some(be_u32(data, os2 + 78)? & CJK_CODE_PAGES != 0)
}

fn is_cjk_letter(letter: char) -> bool {
    matches!(letter, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{ac00}'..='\u{d7a3}')
}

fn variable_weight_max(data: &[u8], face_index: u32) -> Option<u16> {
    let fvar = find_table(data, face_index, b"fvar")?;
    let axes = fvar + be_u16(data, fvar + 4)? as usize;
    let axis_count = be_u16(data, fvar + 8)? as usize;
    let axis_size = be_u16(data, fvar + 10)? as usize;
    for index in 0..axis_count {
        let axis = axes + index * axis_size;
        if data.get(axis..axis + 4)? == b"wght" {
            return Some((be_u32(data, axis + 12)? >> 16) as u16);
        }
    }
    None
}

fn load_system_font_families() -> Vec<String> {
    let mut database = fontdb::Database::new();
    database.load_system_fonts();
    let mut faces: Vec<ListedFace> = Vec::new();
    for face in database.faces() {
        let mut weight = face.weight.0;
        let mut is_cjk = face
            .families
            .iter()
            .any(|(name, _)| name.chars().any(is_cjk_letter));
        if weight < BOLD_WEIGHT {
            let read = database.with_face_data(face.id, |data, index| {
                (
                    variable_weight_max(data, index),
                    declares_cjk_code_page(data, index),
                )
            });
            if let Some((axis_max, declares_cjk)) = read {
                weight = weight.max(axis_max.unwrap_or(0));
                is_cjk |= declares_cjk.unwrap_or(false);
            }
        }
        for (name, _) in &face.families {
            faces.push(ListedFace {
                name: name.clone(),
                weight,
                is_cjk,
            });
        }
    }
    offered_families(faces)
}

#[tauri::command]
pub(crate) async fn list_system_fonts() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(load_system_font_families)
        .await
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::{
        declares_cjk_code_page, is_cjk_letter, offered_families, variable_weight_max, ListedFace,
    };

    fn faces(entries: &[(&str, u16)]) -> Vec<ListedFace> {
        entries
            .iter()
            .map(|(name, weight)| ListedFace {
                name: (*name).to_string(),
                weight: *weight,
                is_cjk: false,
            })
            .collect()
    }

    #[test]
    fn offers_a_chinese_font_that_has_no_bold_face() {
        let families = offered_families(["SimSun", "宋体"].map(|name| ListedFace {
            name: name.to_string(),
            weight: 400,
            is_cjk: true,
        }));
        assert_eq!(families, vec!["SimSun", "宋体"]);
    }

    fn font_with_code_pages(version: u16, code_pages: u32) -> Vec<u8> {
        let mut font = vec![0u8; 28 + 86];
        font[..4].copy_from_slice(&0x0001_0000u32.to_be_bytes());
        font[4..6].copy_from_slice(&1u16.to_be_bytes());
        font[12..16].copy_from_slice(b"OS/2");
        font[20..24].copy_from_slice(&28u32.to_be_bytes());
        font[24..28].copy_from_slice(&86u32.to_be_bytes());
        font[28..30].copy_from_slice(&version.to_be_bytes());
        font[28 + 78..28 + 82].copy_from_slice(&code_pages.to_be_bytes());
        font
    }

    #[test]
    fn reads_the_cjk_code_pages() {
        for bit in 17..=21 {
            let font = font_with_code_pages(4, 1 << bit);
            assert_eq!(declares_cjk_code_page(&font, 0), Some(true));
        }
        for bit in [0, 1, 16, 22] {
            let font = font_with_code_pages(4, 1 << bit);
            assert_eq!(declares_cjk_code_page(&font, 0), Some(false));
        }
        let old_font = font_with_code_pages(0, 1 << 18);
        assert_eq!(declares_cjk_code_page(&old_font, 0), None);
        let font = font_with_code_pages(4, 1 << 18);
        for end in 0..font.len() {
            declares_cjk_code_page(&font[..end], 0);
        }
    }

    #[test]
    fn knows_the_letters_of_a_cjk_font_name() {
        for name in ["楷体", "ゴシック", "맑은 고딕"] {
            assert!(name.chars().any(is_cjk_letter), "{name}");
        }
        assert!(!"Segoe UI Привет".chars().any(is_cjk_letter));
    }

    #[test]
    fn dedupes_trims_and_sorts_case_insensitively() {
        let families = offered_families(faces(&[
            ("Zilla Slab", 700),
            (" inter ", 400),
            (" inter ", 700),
            ("Inter", 400),
            ("", 700),
            ("arial", 700),
            ("Inter", 700),
        ]));
        assert_eq!(families, vec!["arial", "Inter", "inter", "Zilla Slab"]);
    }

    #[test]
    fn drops_families_whose_faces_all_stop_below_semibold() {
        let families = offered_families(faces(&[
            ("Ink Free", 400),
            ("Noto Sans Lisu", 500),
            ("Segoe UI", 400),
            ("Segoe UI", 600),
        ]));
        assert_eq!(families, vec!["Segoe UI"]);
    }

    #[test]
    fn a_bold_face_spelled_differently_still_counts() {
        let families = offered_families(faces(&[("Inter", 400), ("INTER", 700)]));
        assert_eq!(families, vec!["INTER", "Inter"]);
    }

    fn font_with_axis(tag: &[u8; 4], max_weight: u16, start: u32) -> Vec<u8> {
        let mut fvar: Vec<u8> = Vec::new();
        fvar.extend_from_slice(&1u16.to_be_bytes());
        fvar.extend_from_slice(&0u16.to_be_bytes());
        fvar.extend_from_slice(&16u16.to_be_bytes());
        fvar.extend_from_slice(&2u16.to_be_bytes());
        fvar.extend_from_slice(&1u16.to_be_bytes());
        fvar.extend_from_slice(&20u16.to_be_bytes());
        fvar.extend_from_slice(&0u16.to_be_bytes());
        fvar.extend_from_slice(&0u16.to_be_bytes());
        fvar.extend_from_slice(tag);
        fvar.extend_from_slice(&(100u32 << 16).to_be_bytes());
        fvar.extend_from_slice(&(400u32 << 16).to_be_bytes());
        fvar.extend_from_slice(&((max_weight as u32) << 16).to_be_bytes());
        fvar.extend_from_slice(&0u16.to_be_bytes());
        fvar.extend_from_slice(&0u16.to_be_bytes());

        let mut font: Vec<u8> = Vec::new();
        font.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        font.extend_from_slice(&1u16.to_be_bytes());
        font.extend_from_slice(&[0; 6]);
        font.extend_from_slice(b"fvar");
        font.extend_from_slice(&0u32.to_be_bytes());
        font.extend_from_slice(&(start + 28).to_be_bytes());
        font.extend_from_slice(&(fvar.len() as u32).to_be_bytes());
        font.extend_from_slice(&fvar);
        font
    }

    #[test]
    fn reads_the_top_of_the_weight_axis() {
        assert_eq!(variable_weight_max(&font_with_axis(b"wght", 900, 0), 0), Some(900));
    }

    #[test]
    fn ignores_a_font_with_no_weight_axis() {
        assert_eq!(variable_weight_max(&font_with_axis(b"wdth", 900, 0), 0), None);
        assert_eq!(variable_weight_max(&[0x00, 0x01, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0], 0), None);
    }

    #[test]
    fn a_collection_reads_the_requested_font() {
        let inner = font_with_axis(b"wght", 800, 16);
        let mut collection: Vec<u8> = Vec::new();
        collection.extend_from_slice(b"ttcf");
        collection.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        collection.extend_from_slice(&1u32.to_be_bytes());
        collection.extend_from_slice(&16u32.to_be_bytes());
        collection.extend_from_slice(&inner);
        assert_eq!(variable_weight_max(&collection, 0), Some(800));
        assert_eq!(variable_weight_max(&collection, 1000), None);
    }

    #[test]
    fn a_truncated_font_never_panics() {
        let font = font_with_axis(b"wght", 900, 0);
        for end in 0..font.len() {
            let read = variable_weight_max(&font[..end], 0);
            assert!(matches!(read, None | Some(900)), "truncated at {end} read {read:?}");
        }
    }

    #[test]
    fn command_is_registered() {
        let source = include_str!("lib.rs");
        let handler = source
            .split_once("tauri::generate_handler![")
            .and_then(|(_, rest)| rest.split_once("])").map(|(commands, _)| commands))
            .expect("Tauri command handler should be present");
        assert!(handler.contains("list_system_fonts,"));
    }
}
