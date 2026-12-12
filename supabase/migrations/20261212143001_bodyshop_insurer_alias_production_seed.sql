-- AUTO-GENERATED supplemental aliases
INSERT INTO public.settings_insurance_company_aliases (company_id, alias_key, alias_key_compact, source_kind)
SELECT c.id, s.alias_key, s.alias_key_compact, 'production_seed'
FROM (
  SELECT 'ACKO'::text AS display_name, 'acko'::text AS alias_key, 'acko'::text AS alias_key_compact
  UNION ALL
  SELECT 'ACKO'::text AS display_name, 'acko general insurance limited'::text AS alias_key, 'ackogeneralinsurancelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'ACKO'::text AS display_name, 'acko general insurance limited c/o damyanti sharma'::text AS alias_key, 'ackogeneralinsurancelimitedcodamyantisharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ACKO'::text AS display_name, 'acko general insurance limited c/o jugal kishore sharma'::text AS alias_key, 'ackogeneralinsurancelimitedcojugalkishoresharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ACKO'::text AS display_name, 'acko general insurance limited c/o parul misra'::text AS alias_key, 'ackogeneralinsurancelimitedcoparulmisra'::text AS alias_key_compact
  UNION ALL
  SELECT 'ACKO'::text AS display_name, 'acko general insurance limited c/o radhakrishan goyal'::text AS alias_key, 'ackogeneralinsurancelimitedcoradhakrishangoyal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ACKO'::text AS display_name, 'acko general insurance limited c/o sharwan swami'::text AS alias_key, 'ackogeneralinsurancelimitedcosharwanswami'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'bajaj general'::text AS alias_key, 'bajajgeneral'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'bajaj general insurance'::text AS alias_key, 'bajajgeneralinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'bajaj general insurance co. ltd.'::text AS alias_key, 'bajajgeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Chola MS'::text AS display_name, 'chola'::text AS alias_key, 'chola'::text AS alias_key_compact
  UNION ALL
  SELECT 'Chola MS'::text AS display_name, 'chola ms'::text AS alias_key, 'cholams'::text AS alias_key_compact
  UNION ALL
  SELECT 'Chola MS'::text AS display_name, 'cholamandalam ms general insurance company limited c/o dharam raj meena'::text AS alias_key, 'cholamandalammsgeneralinsurancecompanylimitedcodharamrajmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Chola MS'::text AS display_name, 'cholamandalam ms general insurance company limited'::text AS alias_key, 'cholamandalammsgeneralinsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'digit'::text AS alias_key, 'digit'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'future generali'::text AS alias_key, 'futuregenerali'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali'::text AS alias_key, 'generali'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central'::text AS alias_key, 'generalicentral'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance co. ltd.'::text AS alias_key, 'generalicentralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited c/o amarjeet singh panwar'::text AS alias_key, 'generalicentralinsurancecompanylimitedcoamarjeetsinghpanwar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited'::text AS alias_key, 'generalicentralinsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited c/o asha meena'::text AS alias_key, 'generalicentralinsurancecompanylimitedcoashameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited c/o atul singh kushwah'::text AS alias_key, 'generalicentralinsurancecompanylimitedcoatulsinghkushwah'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited c/o bhavika thakural'::text AS alias_key, 'generalicentralinsurancecompanylimitedcobhavikathakural'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited c/o dileep singh rajput'::text AS alias_key, 'generalicentralinsurancecompanylimitedcodileepsinghrajput'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited c/o indu jangid'::text AS alias_key, 'generalicentralinsurancecompanylimitedcoindujangid'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited c/o narendra singh'::text AS alias_key, 'generalicentralinsurancecompanylimitedconarendrasingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited c/o rajesh kuamr jain'::text AS alias_key, 'generalicentralinsurancecompanylimitedcorajeshkuamrjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited c/o ram kishore'::text AS alias_key, 'generalicentralinsurancecompanylimitedcoramkishore'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited c/o sateesh kumar yadav'::text AS alias_key, 'generalicentralinsurancecompanylimitedcosateeshkumaryadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Generali Central'::text AS display_name, 'generali central insurance company limited('::text AS alias_key, 'generalicentralinsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit'::text AS alias_key, 'godigit'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o abhishek sharma'::text AS alias_key, 'godigitgeneralinsurancelimitedcoabhisheksharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited'::text AS alias_key, 'godigitgeneralinsurancelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o ajay verma'::text AS alias_key, 'godigitgeneralinsurancelimitedcoajayverma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o akshay'::text AS alias_key, 'godigitgeneralinsurancelimitedcoakshay'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o ankit singh'::text AS alias_key, 'godigitgeneralinsurancelimitedcoankitsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o arpit ghiya'::text AS alias_key, 'godigitgeneralinsurancelimitedcoarpitghiya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o ashok saini'::text AS alias_key, 'godigitgeneralinsurancelimitedcoashoksaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o bal kishan yadav'::text AS alias_key, 'godigitgeneralinsurancelimitedcobalkishanyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o chaturbhuj prasad sharma'::text AS alias_key, 'godigitgeneralinsurancelimitedcochaturbhujprasadsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o deepak kumar pareek'::text AS alias_key, 'godigitgeneralinsurancelimitedcodeepakkumarpareek'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o gurvinder singh'::text AS alias_key, 'godigitgeneralinsurancelimitedcogurvindersingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o hitesh goyal'::text AS alias_key, 'godigitgeneralinsurancelimitedcohiteshgoyal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o m/s ahuja corporation private limited'::text AS alias_key, 'godigitgeneralinsurancelimitedcomsahujacorporationprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o mahesh kumar'::text AS alias_key, 'godigitgeneralinsurancelimitedcomaheshkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o naveen parashar'::text AS alias_key, 'godigitgeneralinsurancelimitedconaveenparashar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o padam chand regar'::text AS alias_key, 'godigitgeneralinsurancelimitedcopadamchandregar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o pawan kumar jain'::text AS alias_key, 'godigitgeneralinsurancelimitedcopawankumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o rahil jain'::text AS alias_key, 'godigitgeneralinsurancelimitedcorahiljain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o rahul sharma'::text AS alias_key, 'godigitgeneralinsurancelimitedcorahulsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o raj kumar menghani'::text AS alias_key, 'godigitgeneralinsurancelimitedcorajkumarmenghani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o rajaram sharma'::text AS alias_key, 'godigitgeneralinsurancelimitedcorajaramsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o ramesh chandra sharma'::text AS alias_key, 'godigitgeneralinsurancelimitedcorameshchandrasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o rashmi singh'::text AS alias_key, 'godigitgeneralinsurancelimitedcorashmisingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o shubham agarwal'::text AS alias_key, 'godigitgeneralinsurancelimitedcoshubhamagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o smriti bagga'::text AS alias_key, 'godigitgeneralinsurancelimitedcosmritibagga'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o sumit verma'::text AS alias_key, 'godigitgeneralinsurancelimitedcosumitverma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o sunita sisodiya'::text AS alias_key, 'godigitgeneralinsurancelimitedcosunitasisodiya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance limited c/o vishwas kumar sain'::text AS alias_key, 'godigitgeneralinsurancelimitedcovishwaskumarsain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit general insurance ltd.'::text AS alias_key, 'godigitgeneralinsuranceltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'godigit general insurance ltd.'::text AS alias_key, 'godigitgeneralinsuranceltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc'::text AS alias_key, 'hdfc'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc bank'::text AS alias_key, 'hdfcbank'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo'::text AS alias_key, 'hdfcergo'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o ajay karnawat'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcoajaykarnawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o ajay kumar sharma'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcoajaykumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o akash jain'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcoakashjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o akshay garg'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcoakshaygarg'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o amit kumar jain'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcoamitkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o amit saini'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcoamitsaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o arun kumar jain'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcoarunkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o bhupendra singh'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcobhupendrasingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o dilip kumar lalwani'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcodilipkumarlalwani'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o garima agarwal'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcogarimaagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o hardeep singh'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcohardeepsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o harsh bangur'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcoharshbangur'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o heera lal gurjar'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcoheeralalgurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o himanshu garg'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcohimanshugarg'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o jeetendra singh jadon'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcojeetendrasinghjadon'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o kumar bachani'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcokumarbachani'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o m/s apmode international private limited'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcomsapmodeinternationalprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o m/s hdfc bank limited'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcomshdfcbanklimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o m/s hdfc bank ltd'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcomshdfcbankltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o m/s sanjay bricks company'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcomssanjaybrickscompany'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o manoj kumar jain'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcomanojkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o megha gupta'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcomeghagupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o mirza talib'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcomirzatalib'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o mohit khandelwal'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcomohitkhandelwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o muzaffar ahamad qureshi'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcomuzaffarahamadqureshi'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o nitesh dhawan'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedconiteshdhawan'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o omprakash azad'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcoomprakashazad'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o raju lal meena'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcorajulalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o richa monga'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcorichamonga'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o sonu bairwa'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcosonubairwa'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o sushila devi'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcosushiladevi'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o vikash kumar'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcovikashkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company limited c/o vishal bajaj'::text AS alias_key, 'hdfcergogeneralinsurancecompanylimitedcovishalbajaj'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o dilip kumar lalwani'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcodilipkumarlalwani'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd.'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o harsh bangur'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcoharshbangur'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o komal gupta'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcokomalgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o m/s alka electrical'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcomsalkaelectrical'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o m/s sieger building systems private limited'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcomssiegerbuildingsystemsprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o pooja paliwal'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcopoojapaliwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o pratik sanwaria'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcopratiksanwaria'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o pushpa gurjar'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcopushpagurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o rajendra kumar khandelwal'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcorajendrakumarkhandelwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o rakesh sharma'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcorakeshsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o sanjay choudhary'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcosanjaychoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc ergo general insurance company ltd. c/o sanjeev arora'::text AS alias_key, 'hdfcergogeneralinsurancecompanyltdcosanjeevarora'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'hdfc general insurance'::text AS alias_key, 'hdfcgeneralinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'HDFC ERGO'::text AS display_name, 'icichdfc ergo'::text AS alias_key, 'icichdfcergo'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici'::text AS alias_key, 'icici'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici  lombard'::text AS alias_key, 'icicilombard'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard'::text AS alias_key, 'icicilombard'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici group'::text AS alias_key, 'icicigroup'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance'::text AS alias_key, 'icicilombardgeneralinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o aditya kumar'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoadityakumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd'::text AS alias_key, 'icicilombardgeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o amit kumar nagar'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoamitkumarnagar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o anil kumar badaya'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoanilkumarbadaya'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o anil kumar gupta'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoanilkumargupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o ankur kumar mangal'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoankurkumarmangal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o ap realty solutions firm'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoaprealtysolutionsfirm'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o arun kumar sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoarunkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o basant kumar sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcobasantkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o bhavy choudhary'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcobhavychoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o bhavya choudhary'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcobhavyachoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o chetan swaroop sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcochetanswaroopsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o chetna meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcochetnameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o deepak singh tomar'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcodeepaksinghtomar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o dev yash saxena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcodevyashsaxena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o dhananjay kumar'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcodhananjaykumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o dheeraj kumar choudhary'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcodheerajkumarchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o giriraj sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcogirirajsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o girraj prasad sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcogirrajprasadsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o harendra choudhary'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoharendrachoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o hariram gurjar'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcohariramgurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o himmat singh meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcohimmatsinghmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o jitendra kumar'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcojitendrakumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o jolly chandhok'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcojollychandhok'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o keshav goyal'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcokeshavgoyal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o keshav gupta'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcokeshavgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o keshav meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcokeshavmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o krishan kumar saini'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcokrishankumarsaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o kuldeep meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcokuldeepmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o kumar singh'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcokumarsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o kunal yadav'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcokunalyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o laxmi devi'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcolaxmidevi'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o m/s ankur agencies'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomsankuragencies'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o m/s gangamani fashions ( art & crafts)'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomsgangamanifashionsartcrafts'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o m/s gangamani fashions ( art and crafts)'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomsgangamanifashionsartandcrafts'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o m/s jaipurism global'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomsjaipurismglobal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o m/s lucky agencies'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomsluckyagencies'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o m/s moonka chemical c/o manish goyal'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomsmoonkachemicalcomanishgoyal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o m/s namotech consultancy services llp'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomsnamotechconsultancyservicesllp'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o m/s orfin appliances rajasthan'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomsorfinappliancesrajasthan'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o m/s rishwa enterprises'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomsrishwaenterprises'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o m/s shiv felts industries'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomsshivfeltsindustries'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o mahaveer jangid'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomahaveerjangid'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o manish bagari'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomanishbagari'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o manoj mathur'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomanojmathur'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o manoj meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomanojmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o meena singh'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomeenasingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o mohammed ayan'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomohammedayan'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o momraj singh'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomomrajsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o mudit parnami'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcomuditparnami'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o narayan lal kumawat'::text AS alias_key, 'icicilombardgeneralinsurancecoltdconarayanlalkumawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o navdeep singh bains'::text AS alias_key, 'icicilombardgeneralinsurancecoltdconavdeepsinghbains'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o navratan saini'::text AS alias_key, 'icicilombardgeneralinsurancecoltdconavratansaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o neetu meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdconeetumeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o nehal mittal'::text AS alias_key, 'icicilombardgeneralinsurancecoltdconehalmittal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o nikita dudani'::text AS alias_key, 'icicilombardgeneralinsurancecoltdconikitadudani'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o om prakash gupta'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoomprakashgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o peeyush gupta'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcopeeyushgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o pinkesh sirra'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcopinkeshsirra'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o poonam agarwal'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcopoonamagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o praveen kumar chhajer'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcopraveenkumarchhajer'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o praween paliwal'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcopraweenpaliwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o prem chand kumawat'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcopremchandkumawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o prerna saluja dang'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoprernasalujadang'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o priyanka chouhan'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcopriyankachouhan'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o priyanka kumari meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcopriyankakumarimeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o rajendra kumar agarwal'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcorajendrakumaragarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o rajendra singh meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcorajendrasinghmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o rajesh pooniya'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcorajeshpooniya'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o rakesh kumar gurjar'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcorakeshkumargurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o rama meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoramameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o ramakant sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoramakantsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o ramavatar sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoramavatarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o ramawatar meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoramawatarmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o ramawtar meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoramawtarmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o ramesh chand meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcorameshchandmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o rameshwar prasad yadav'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcorameshwarprasadyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o ramnarayan sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoramnarayansharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o ramraj dagar'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoramrajdagar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o ravi kumar kumawat'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoravikumarkumawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o roshan kumar choudhary'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoroshankumarchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o sandeep kumar sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcosandeepkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o sandeep singh dhaked'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcosandeepsinghdhaked'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o satpal singh'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcosatpalsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o satya dwivedi'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcosatyadwivedi'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o shankar lal sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoshankarlalsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o shray jain'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoshrayjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o shyojiram choudhary'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcoshyojiramchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o sonam krishna'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcosonamkrishna'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o sudhanshu jain'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcosudhanshujain'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o sun shine automation india ltd'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcosunshineautomationindialtd'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o sunil sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcosunilsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o surendra kumar prajapat'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcosurendrakumarprajapat'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o tanu sharma'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcotanusharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o vibhu dhariwal'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcovibhudhariwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o vijay pal meena'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcovijaypalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o vijendra prakash gautam'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcovijendraprakashgautam'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o vinay tambi'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcovinaytambi'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co ltd c/o vinod kumar yadav'::text AS alias_key, 'icicilombardgeneralinsurancecoltdcovinodkumaryadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombard general insurance co. ltd.'::text AS alias_key, 'icicilombardgeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'icici lombrad'::text AS alias_key, 'icicilombrad'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'iffco tokio'::text AS alias_key, 'iffcotokio'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'iffco tokio general insurance co. ltd.'::text AS alias_key, 'iffcotokiogeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'iffco tokio gic ltd c/o anil kumar sharma'::text AS alias_key, 'iffcotokiogicltdcoanilkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'iffco tokio gic ltd'::text AS alias_key, 'iffcotokiogicltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'iffco tokio gic ltd c/o m/s ac & rc associates'::text AS alias_key, 'iffcotokiogicltdcomsacrcassociates'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'iffco tokio gic ltd c/o yogesh israni'::text AS alias_key, 'iffcotokiogicltdcoyogeshisrani'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'iffco tokiy'::text AS alias_key, 'iffcotokiy'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'iffco tokiyo'::text AS alias_key, 'iffcotokiyo'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'kotak'::text AS alias_key, 'kotak'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'kotak general'::text AS alias_key, 'kotakgeneral'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty'::text AS alias_key, 'liberty'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general'::text AS alias_key, 'libertygeneral'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general insurance'::text AS alias_key, 'libertygeneralinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general insurance limited'::text AS alias_key, 'libertygeneralinsurancelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general insurance limited c/o ajay sharma'::text AS alias_key, 'libertygeneralinsurancelimitedcoajaysharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general insurance limited c/o chandra prakash sharma'::text AS alias_key, 'libertygeneralinsurancelimitedcochandraprakashsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general insurance limited c/o harsh sharma'::text AS alias_key, 'libertygeneralinsurancelimitedcoharshsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general insurance limited c/o radhika kotwani'::text AS alias_key, 'libertygeneralinsurancelimitedcoradhikakotwani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general insurance limited c/o sanjeev kumar sidana'::text AS alias_key, 'libertygeneralinsurancelimitedcosanjeevkumarsidana'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general insurance limited c/o sushil agarwal'::text AS alias_key, 'libertygeneralinsurancelimitedcosushilagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general insurance limited c/o urmila khandelwal'::text AS alias_key, 'libertygeneralinsurancelimitedcourmilakhandelwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty general insurance limited c/o vijay kumar sodani'::text AS alias_key, 'libertygeneralinsurancelimitedcovijaykumarsodani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty insurance'::text AS alias_key, 'libertyinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'ACKO'::text AS display_name, 'm/s acko general insurance limited c/o ashu kumar'::text AS alias_key, 'msackogeneralinsurancelimitedcoashukumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ACKO'::text AS display_name, 'm/s acko general insurance limited c/o krishna devi'::text AS alias_key, 'msackogeneralinsurancelimitedcokrishnadevi'::text AS alias_key_compact
  UNION ALL
  SELECT 'ACKO'::text AS display_name, 'm/s acko general insurance limited c/o lukman khan'::text AS alias_key, 'msackogeneralinsurancelimitedcolukmankhan'::text AS alias_key_compact
  UNION ALL
  SELECT 'ACKO'::text AS display_name, 'm/s acko general insurance limited c/o meenakshi patel'::text AS alias_key, 'msackogeneralinsurancelimitedcomeenakshipatel'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o aayush saini'::text AS alias_key, 'msbajajgeneralinsurancelimitedcoaayushsaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'bajaj general insurance limited'::text AS alias_key, 'bajajgeneralinsurancelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o akash ola'::text AS alias_key, 'msbajajgeneralinsurancelimitedcoakashola'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o akash olla'::text AS alias_key, 'msbajajgeneralinsurancelimitedcoakasholla'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o amit agarwal'::text AS alias_key, 'msbajajgeneralinsurancelimitedcoamitagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o anil kumar'::text AS alias_key, 'msbajajgeneralinsurancelimitedcoanilkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o anubha khandelwal'::text AS alias_key, 'msbajajgeneralinsurancelimitedcoanubhakhandelwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o arvind kumar jain'::text AS alias_key, 'msbajajgeneralinsurancelimitedcoarvindkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o brijesh meena'::text AS alias_key, 'msbajajgeneralinsurancelimitedcobrijeshmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o deepesh yadav'::text AS alias_key, 'msbajajgeneralinsurancelimitedcodeepeshyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o gajendra singh'::text AS alias_key, 'msbajajgeneralinsurancelimitedcogajendrasingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o gajendra singh rajawat'::text AS alias_key, 'msbajajgeneralinsurancelimitedcogajendrasinghrajawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o gopi chand gurjar'::text AS alias_key, 'msbajajgeneralinsurancelimitedcogopichandgurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o hari kishan saini'::text AS alias_key, 'msbajajgeneralinsurancelimitedcoharikishansaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o kamal sharma'::text AS alias_key, 'msbajajgeneralinsurancelimitedcokamalsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o kirti sharma'::text AS alias_key, 'msbajajgeneralinsurancelimitedcokirtisharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o m/s ankit packaging'::text AS alias_key, 'msbajajgeneralinsurancelimitedcomsankitpackaging'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o m/s bhavya fabrics'::text AS alias_key, 'msbajajgeneralinsurancelimitedcomsbhavyafabrics'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o m/s opticellar innovation private limited'::text AS alias_key, 'msbajajgeneralinsurancelimitedcomsopticellarinnovationprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o m/s shri narayan sales'::text AS alias_key, 'msbajajgeneralinsurancelimitedcomsshrinarayansales'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o mahesh bhardwaj'::text AS alias_key, 'msbajajgeneralinsurancelimitedcomaheshbhardwaj'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o manoj mohan'::text AS alias_key, 'msbajajgeneralinsurancelimitedcomanojmohan'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o mrs. priyanka'::text AS alias_key, 'msbajajgeneralinsurancelimitedcomrspriyanka'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o raj kumar jain'::text AS alias_key, 'msbajajgeneralinsurancelimitedcorajkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o rajendra prasad vijay'::text AS alias_key, 'msbajajgeneralinsurancelimitedcorajendraprasadvijay'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o rakesh puri'::text AS alias_key, 'msbajajgeneralinsurancelimitedcorakeshpuri'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o roji bhadauria'::text AS alias_key, 'msbajajgeneralinsurancelimitedcorojibhadauria'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o satya narayan khinchee'::text AS alias_key, 'msbajajgeneralinsurancelimitedcosatyanarayankhinchee'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o shashank jain'::text AS alias_key, 'msbajajgeneralinsurancelimitedcoshashankjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o sita devi'::text AS alias_key, 'msbajajgeneralinsurancelimitedcositadevi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Bajaj General'::text AS display_name, 'm/s bajaj general insurance limited c/o uttam kumar sharma'::text AS alias_key, 'msbajajgeneralinsurancelimitedcouttamkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Chola MS'::text AS display_name, 'm/s chola ms gic ltd c/o arpit nolkha'::text AS alias_key, 'mscholamsgicltdcoarpitnolkha'::text AS alias_key_compact
  UNION ALL
  SELECT 'Chola MS'::text AS display_name, 'chola ms gic ltd'::text AS alias_key, 'cholamsgicltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Chola MS'::text AS display_name, 'm/s chola ms gic ltd c/o m/s au small finance bank limited'::text AS alias_key, 'mscholamsgicltdcomsausmallfinancebanklimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'm/s go digit gic ltd c/o amit agarwal'::text AS alias_key, 'msgodigitgicltdcoamitagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'go digit gic ltd'::text AS alias_key, 'godigitgicltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'm/s go digit gic ltd c/o m/s sant engineering works'::text AS alias_key, 'msgodigitgicltdcomssantengineeringworks'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'm/s go digit gic ltd c/o manish bhardwaj'::text AS alias_key, 'msgodigitgicltdcomanishbhardwaj'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'm/s go digit gic ltd c/o munni kumari vijay'::text AS alias_key, 'msgodigitgicltdcomunnikumarivijay'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'm/s go digit gic ltd c/o nagina jain'::text AS alias_key, 'msgodigitgicltdconaginajain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'm/s go digit gic ltd c/o prashant kumbhaj'::text AS alias_key, 'msgodigitgicltdcoprashantkumbhaj'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'm/s go digit gic ltd c/o sanjay chanda'::text AS alias_key, 'msgodigitgicltdcosanjaychanda'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'm/s go digit gic ltd c/o seema meena'::text AS alias_key, 'msgodigitgicltdcoseemameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Go Digit'::text AS display_name, 'm/s go digit gic ltd c/o umesh sharma'::text AS alias_key, 'msgodigitgicltdcoumeshsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o abhinav meena'::text AS alias_key, 'msicicilombardgeneralinsurancecoabhinavmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o abhishek byadwal'::text AS alias_key, 'msicicilombardgeneralinsurancecoabhishekbyadwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o abhishek sharma'::text AS alias_key, 'msicicilombardgeneralinsurancecoabhisheksharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o ajay kumar saini'::text AS alias_key, 'msicicilombardgeneralinsurancecoajaykumarsaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o anant sharma'::text AS alias_key, 'msicicilombardgeneralinsurancecoanantsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o anil akar'::text AS alias_key, 'msicicilombardgeneralinsurancecoanilakar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o anshul lokwani'::text AS alias_key, 'msicicilombardgeneralinsurancecoanshullokwani'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o arushi rajawat'::text AS alias_key, 'msicicilombardgeneralinsurancecoarushirajawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o ashutosh sharma'::text AS alias_key, 'msicicilombardgeneralinsurancecoashutoshsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o ashwini kumar tripathi'::text AS alias_key, 'msicicilombardgeneralinsurancecoashwinikumartripathi'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o atul gupta'::text AS alias_key, 'msicicilombardgeneralinsurancecoatulgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o atul kumar gupta'::text AS alias_key, 'msicicilombardgeneralinsurancecoatulkumargupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o au small finance bank limited'::text AS alias_key, 'msicicilombardgeneralinsurancecoausmallfinancebanklimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o bharti salunke'::text AS alias_key, 'msicicilombardgeneralinsurancecobhartisalunke'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o chitra sharma'::text AS alias_key, 'msicicilombardgeneralinsurancecochitrasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o dhan singh gurjar'::text AS alias_key, 'msicicilombardgeneralinsurancecodhansinghgurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o gajendra jangid'::text AS alias_key, 'msicicilombardgeneralinsurancecogajendrajangid'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o gaurav naniwal'::text AS alias_key, 'msicicilombardgeneralinsurancecogauravnaniwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o gaurav sharma'::text AS alias_key, 'msicicilombardgeneralinsurancecogauravsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o gulshan prajapati'::text AS alias_key, 'msicicilombardgeneralinsurancecogulshanprajapati'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o hanuman gurjar'::text AS alias_key, 'msicicilombardgeneralinsurancecohanumangurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o hari prasad sharma'::text AS alias_key, 'msicicilombardgeneralinsurancecohariprasadsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o hemlata choudhary'::text AS alias_key, 'msicicilombardgeneralinsurancecohemlatachoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o janmesh meena'::text AS alias_key, 'msicicilombardgeneralinsurancecojanmeshmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o jitendra singh rathore'::text AS alias_key, 'msicicilombardgeneralinsurancecojitendrasinghrathore'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o kalpna'::text AS alias_key, 'msicicilombardgeneralinsurancecokalpna'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o kamlesh saroj'::text AS alias_key, 'msicicilombardgeneralinsurancecokamleshsaroj'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o m/s amphij elite india private limited'::text AS alias_key, 'msicicilombardgeneralinsurancecomsamphijeliteindiaprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o m/s narayan industries'::text AS alias_key, 'msicicilombardgeneralinsurancecomsnarayanindustries'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o m/s nmnc designs private limited'::text AS alias_key, 'msicicilombardgeneralinsurancecomsnmncdesignsprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o madhav mamodia'::text AS alias_key, 'msicicilombardgeneralinsurancecomadhavmamodia'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o madhup kumar'::text AS alias_key, 'msicicilombardgeneralinsurancecomadhupkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o mahesh chand meena'::text AS alias_key, 'msicicilombardgeneralinsurancecomaheshchandmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o mahinder pratap singh chaudhary'::text AS alias_key, 'msicicilombardgeneralinsurancecomahinderpratapsinghchaudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o manisha agrawal'::text AS alias_key, 'msicicilombardgeneralinsurancecomanishaagrawal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o manisha jat'::text AS alias_key, 'msicicilombardgeneralinsurancecomanishajat'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o manoj kumar'::text AS alias_key, 'msicicilombardgeneralinsurancecomanojkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o mrs. anjali'::text AS alias_key, 'msicicilombardgeneralinsurancecomrsanjali'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o mukesh kumar sharma'::text AS alias_key, 'msicicilombardgeneralinsurancecomukeshkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o pankaj saxena'::text AS alias_key, 'msicicilombardgeneralinsurancecopankajsaxena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o pawan kumar sahu'::text AS alias_key, 'msicicilombardgeneralinsurancecopawankumarsahu'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o pradeep singh jaitawat'::text AS alias_key, 'msicicilombardgeneralinsurancecopradeepsinghjaitawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o prashant singh'::text AS alias_key, 'msicicilombardgeneralinsurancecoprashantsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o praveen kumar sharma'::text AS alias_key, 'msicicilombardgeneralinsurancecopraveenkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o priyanka'::text AS alias_key, 'msicicilombardgeneralinsurancecopriyanka'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o rahul jain'::text AS alias_key, 'msicicilombardgeneralinsurancecorahuljain'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o rajendra kumar meena'::text AS alias_key, 'msicicilombardgeneralinsurancecorajendrakumarmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o ravi kumar bansal'::text AS alias_key, 'msicicilombardgeneralinsurancecoravikumarbansal'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o rohit jain'::text AS alias_key, 'msicicilombardgeneralinsurancecorohitjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o rohit singh naruka'::text AS alias_key, 'msicicilombardgeneralinsurancecorohitsinghnaruka'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o santosh meena'::text AS alias_key, 'msicicilombardgeneralinsurancecosantoshmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o soniya gupta'::text AS alias_key, 'msicicilombardgeneralinsurancecosoniyagupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o suman gupta'::text AS alias_key, 'msicicilombardgeneralinsurancecosumangupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o sunil kansana'::text AS alias_key, 'msicicilombardgeneralinsurancecosunilkansana'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o suresh durgani'::text AS alias_key, 'msicicilombardgeneralinsurancecosureshdurgani'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o ved prakash gottam'::text AS alias_key, 'msicicilombardgeneralinsurancecovedprakashgottam'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o vikash kumar gupta'::text AS alias_key, 'msicicilombardgeneralinsurancecovikashkumargupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o vishnu singh rajput'::text AS alias_key, 'msicicilombardgeneralinsurancecovishnusinghrajput'::text AS alias_key_compact
  UNION ALL
  SELECT 'ICICI Lombard'::text AS display_name, 'm/s icici lombard general insurance c/o yogita chaudhary'::text AS alias_key, 'msicicilombardgeneralinsurancecoyogitachaudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o akash singh rajpoot'::text AS alias_key, 'msiffcotokiogicltdcoakashsinghrajpoot'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'iffco tokio gic ltd.'::text AS alias_key, 'iffcotokiogicltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o amit gautam'::text AS alias_key, 'msiffcotokiogicltdcoamitgautam'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o ankit jain'::text AS alias_key, 'msiffcotokiogicltdcoankitjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o bhavana jain'::text AS alias_key, 'msiffcotokiogicltdcobhavanajain'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o chitranjan sharma'::text AS alias_key, 'msiffcotokiogicltdcochitranjansharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o devendra kumar pareek'::text AS alias_key, 'msiffcotokiogicltdcodevendrakumarpareek'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o gaurav kumar sharma'::text AS alias_key, 'msiffcotokiogicltdcogauravkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o harish kumar'::text AS alias_key, 'msiffcotokiogicltdcoharishkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o kusum lata soni'::text AS alias_key, 'msiffcotokiogicltdcokusumlatasoni'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o manish kumar jain'::text AS alias_key, 'msiffcotokiogicltdcomanishkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o pritam kumar jain'::text AS alias_key, 'msiffcotokiogicltdcopritamkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o rahul singh tomar'::text AS alias_key, 'msiffcotokiogicltdcorahulsinghtomar'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o ramesh kumar'::text AS alias_key, 'msiffcotokiogicltdcorameshkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o satyanarayan'::text AS alias_key, 'msiffcotokiogicltdcosatyanarayan'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o shrwan lal bairwa'::text AS alias_key, 'msiffcotokiogicltdcoshrwanlalbairwa'::text AS alias_key_compact
  UNION ALL
  SELECT 'IFFCO Tokio'::text AS display_name, 'm/s iffco tokio gic ltd. c/o vinod kumar yadav'::text AS alias_key, 'msiffcotokiogicltdcovinodkumaryadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o akshat mangal'::text AS alias_key, 'mslibertygicltdcoakshatmangal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'liberty gic ltd.'::text AS alias_key, 'libertygicltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o amit kumar jain'::text AS alias_key, 'mslibertygicltdcoamitkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o anubhav'::text AS alias_key, 'mslibertygicltdcoanubhav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o arun kumar singh jadaun'::text AS alias_key, 'mslibertygicltdcoarunkumarsinghjadaun'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o dharmendra choudhary'::text AS alias_key, 'mslibertygicltdcodharmendrachoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o divya bhatia'::text AS alias_key, 'mslibertygicltdcodivyabhatia'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o lalit kumar kumra'::text AS alias_key, 'mslibertygicltdcolalitkumarkumra'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o m/s astornic lab solutions'::text AS alias_key, 'mslibertygicltdcomsastorniclabsolutions'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o manoj sehgal'::text AS alias_key, 'mslibertygicltdcomanojsehgal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o sheojee lal meena'::text AS alias_key, 'mslibertygicltdcosheojeelalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Liberty General'::text AS display_name, 'm/s liberty gic ltd. c/o umesh wadhwa'::text AS alias_key, 'mslibertygicltdcoumeshwadhwa'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o anil meena'::text AS alias_key, 'msorientalinsurancecoltdcoanilmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'oriental insurance co ltd'::text AS alias_key, 'orientalinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o bhawani singh'::text AS alias_key, 'msorientalinsurancecoltdcobhawanisingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o dayal choudhary'::text AS alias_key, 'msorientalinsurancecoltdcodayalchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o dinesh choudhary'::text AS alias_key, 'msorientalinsurancecoltdcodineshchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o jitendra kumar sharma'::text AS alias_key, 'msorientalinsurancecoltdcojitendrakumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o laksh kaushik'::text AS alias_key, 'msorientalinsurancecoltdcolakshkaushik'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o lalit rohani'::text AS alias_key, 'msorientalinsurancecoltdcolalitrohani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o m/s ezekeb mobility private limited'::text AS alias_key, 'msorientalinsurancecoltdcomsezekebmobilityprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o m/s tsf export house pvt ltd'::text AS alias_key, 'msorientalinsurancecoltdcomstsfexporthousepvtltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o nakul kapahi'::text AS alias_key, 'msorientalinsurancecoltdconakulkapahi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o nimit rawat'::text AS alias_key, 'msorientalinsurancecoltdconimitrawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o nitin jain'::text AS alias_key, 'msorientalinsurancecoltdconitinjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o om prakash bairwa'::text AS alias_key, 'msorientalinsurancecoltdcoomprakashbairwa'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o prashant'::text AS alias_key, 'msorientalinsurancecoltdcoprashant'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o rajesh kumar meena'::text AS alias_key, 'msorientalinsurancecoltdcorajeshkumarmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o ramesh chandra meena'::text AS alias_key, 'msorientalinsurancecoltdcorameshchandrameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o salman qureshi'::text AS alias_key, 'msorientalinsurancecoltdcosalmanqureshi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o shubham golyan'::text AS alias_key, 'msorientalinsurancecoltdcoshubhamgolyan'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o sudhir jain'::text AS alias_key, 'msorientalinsurancecoltdcosudhirjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o vijendra kumar meena'::text AS alias_key, 'msorientalinsurancecoltdcovijendrakumarmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'm/s oriental insurance co ltd c/o vinod kumar sharma'::text AS alias_key, 'msorientalinsurancecoltdcovinodkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o  mukesh didwania'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomukeshdidwania'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'royal sundaram gen.insurance co.ltd'::text AS alias_key, 'royalsundaramgeninsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o 9980835050'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdco9980835050'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o abhishek gupta'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoabhishekgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o anil chechi'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoanilchechi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o anita kumari'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoanitakumari'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o ankit bhatia'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoankitbhatia'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o anoop kumar vaishya'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoanoopkumarvaishya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o bheemraj meena'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcobheemrajmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o deepak khandelwal'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcodeepakkhandelwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o dhanraj sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcodhanrajsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o hanuman sahay meena'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcohanumansahaymeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o hemanth kumar sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcohemanthkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o kajal vaishnav'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcokajalvaishnav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o kalpana sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcokalpanasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o kapil choudhary'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcokapilchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o krishna sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcokrishnasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o kushal chandeja'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcokushalchandeja'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o m/s mantri gems'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomsmantrigems'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o m/s md sons'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomsmdsons'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o m/s nirvana gems & jewels'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomsnirvanagemsjewels'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o maharam choudhary'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomaharamchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o mahesh yadav'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomaheshyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o manish jangid'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomanishjangid'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o manoj gurjar'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomanojgurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o manoj kumar pareek'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomanojkumarpareek'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o manoj kumar yadav'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomanojkumaryadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o mr. rajesh kumar tiwari'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomrrajeshkumartiwari'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o mukesh sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcomukeshsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o nandini meena'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdconandinimeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o nisha gupta'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdconishagupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o pawan kumar gupta'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcopawankumargupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o pooja tak'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcopoojatak'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o preeti'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcopreeti'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o preeti sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcopreetisharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o priya dagar'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcopriyadagar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o raj kamal meena'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcorajkamalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o ramanand yadav'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoramanandyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o ramchandra sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoramchandrasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o ramprasad jat'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoramprasadjat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o ranveer singh choudhary'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoranveersinghchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o ravikant meena'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoravikantmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o reeta devi'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoreetadevi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o rejendra prasad gupta'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcorejendraprasadgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o roshan lal meena'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoroshanlalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o samay singh meena'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcosamaysinghmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o sampurna sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcosampurnasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o sandeep kothari'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcosandeepkothari'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o sanjay kumar sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcosanjaykumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o saroj'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcosaroj'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o seema tanwar'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoseematanwar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o shailendra kumar indoliya'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoshailendrakumarindoliya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o sheela sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcosheelasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o shiv dayal meena'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoshivdayalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o shiv hari meena'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoshivharimeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o shubham mathur'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoshubhammathur'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o shyoram gurjar'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoshyoramgurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o surendra sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcosurendrasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o tanmay sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcotanmaysharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o tulsi das khatri'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcotulsidaskhatri'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o vijay kumar piploda'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcovijaykumarpiploda'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o vijay shankar sharma'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcovijayshankarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o vishal modi'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcovishalmodi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'm/s royal sundaram gen.insurance co.ltd c/o yoginder gulati'::text AS alias_key, 'msroyalsundaramgeninsurancecoltdcoyogindergulati'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o abhishek jain'::text AS alias_key, 'mssbigeneralinsurancecoltdcoabhishekjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'sbi general insurance co.ltd'::text AS alias_key, 'sbigeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o anil poonia'::text AS alias_key, 'mssbigeneralinsurancecoltdcoanilpoonia'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o ashok lalwani'::text AS alias_key, 'mssbigeneralinsurancecoltdcoashoklalwani'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o balram meena'::text AS alias_key, 'mssbigeneralinsurancecoltdcobalrammeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o bhawani shankar jaiman'::text AS alias_key, 'mssbigeneralinsurancecoltdcobhawanishankarjaiman'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o chhagan lal dautania'::text AS alias_key, 'mssbigeneralinsurancecoltdcochhaganlaldautania'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o deepak garg'::text AS alias_key, 'mssbigeneralinsurancecoltdcodeepakgarg'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o dilip kumar kumawat'::text AS alias_key, 'mssbigeneralinsurancecoltdcodilipkumarkumawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o gajendra sharma'::text AS alias_key, 'mssbigeneralinsurancecoltdcogajendrasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o ganesh narayan raigar'::text AS alias_key, 'mssbigeneralinsurancecoltdcoganeshnarayanraigar'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o gaurav yadav'::text AS alias_key, 'mssbigeneralinsurancecoltdcogauravyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o ghanshyam dutt sharma'::text AS alias_key, 'mssbigeneralinsurancecoltdcoghanshyamduttsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o hanuman prashad sharma'::text AS alias_key, 'mssbigeneralinsurancecoltdcohanumanprashadsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o jagdish bishnoi'::text AS alias_key, 'mssbigeneralinsurancecoltdcojagdishbishnoi'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o kamal kishore aludiya'::text AS alias_key, 'mssbigeneralinsurancecoltdcokamalkishorealudiya'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o karan jadon'::text AS alias_key, 'mssbigeneralinsurancecoltdcokaranjadon'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o lavesh kumar khairajani'::text AS alias_key, 'mssbigeneralinsurancecoltdcolaveshkumarkhairajani'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o madhu nayak'::text AS alias_key, 'mssbigeneralinsurancecoltdcomadhunayak'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o mahendra meena'::text AS alias_key, 'mssbigeneralinsurancecoltdcomahendrameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o naveen takhar'::text AS alias_key, 'mssbigeneralinsurancecoltdconaveentakhar'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o nitin kumar'::text AS alias_key, 'mssbigeneralinsurancecoltdconitinkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o om prakash kejriwal'::text AS alias_key, 'mssbigeneralinsurancecoltdcoomprakashkejriwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o rajesh daulatani'::text AS alias_key, 'mssbigeneralinsurancecoltdcorajeshdaulatani'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o rajpal singh'::text AS alias_key, 'mssbigeneralinsurancecoltdcorajpalsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o sanju meena'::text AS alias_key, 'mssbigeneralinsurancecoltdcosanjumeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o satyanarayan yadav'::text AS alias_key, 'mssbigeneralinsurancecoltdcosatyanarayanyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o shishupal singh bhuria'::text AS alias_key, 'mssbigeneralinsurancecoltdcoshishupalsinghbhuria'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o shiv kumar goyal'::text AS alias_key, 'mssbigeneralinsurancecoltdcoshivkumargoyal'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o shivangi pareek'::text AS alias_key, 'mssbigeneralinsurancecoltdcoshivangipareek'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o siddharth ranka'::text AS alias_key, 'mssbigeneralinsurancecoltdcosiddharthranka'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o surendra kumar'::text AS alias_key, 'mssbigeneralinsurancecoltdcosurendrakumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o suryakant sharma'::text AS alias_key, 'mssbigeneralinsurancecoltdcosuryakantsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o taniya joshi'::text AS alias_key, 'mssbigeneralinsurancecoltdcotaniyajoshi'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o tarun bambani'::text AS alias_key, 'mssbigeneralinsurancecoltdcotarunbambani'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'm/s sbi general insurance co.ltd c/o yuvraj meena'::text AS alias_key, 'mssbigeneralinsurancecoltdcoyuvrajmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co. ltd c/o mangal ram meena'::text AS alias_key, 'msthenewindiaassurancecoltdcomangalrammeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'new india assurance co. ltd'::text AS alias_key, 'newindiaassurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co. ltd c/o manoj kumar'::text AS alias_key, 'msthenewindiaassurancecoltdcomanojkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co. ltd c/o pramod kumar katara'::text AS alias_key, 'msthenewindiaassurancecoltdcopramodkumarkatara'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co. ltd c/o yogesh tailor'::text AS alias_key, 'msthenewindiaassurancecoltdcoyogeshtailor'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o  afzal khan'::text AS alias_key, 'msthenewindiaassurancecoltdcoafzalkhan'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'new india assurance co.ltd'::text AS alias_key, 'newindiaassurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o  bharat lal gurjar'::text AS alias_key, 'msthenewindiaassurancecoltdcobharatlalgurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o  ezekeb mobility  private limited'::text AS alias_key, 'msthenewindiaassurancecoltdcoezekebmobilityprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o abhishek kumawat'::text AS alias_key, 'msthenewindiaassurancecoltdcoabhishekkumawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o akhil sogani'::text AS alias_key, 'msthenewindiaassurancecoltdcoakhilsogani'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o amrit lal'::text AS alias_key, 'msthenewindiaassurancecoltdcoamritlal'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o anhilasha singh'::text AS alias_key, 'msthenewindiaassurancecoltdcoanhilashasingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o anjana swarnkar'::text AS alias_key, 'msthenewindiaassurancecoltdcoanjanaswarnkar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ankit dhakar'::text AS alias_key, 'msthenewindiaassurancecoltdcoankitdhakar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o anuroop rai'::text AS alias_key, 'msthenewindiaassurancecoltdcoanurooprai'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o apoorv shrivastava'::text AS alias_key, 'msthenewindiaassurancecoltdcoapoorvshrivastava'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ashish chauhan'::text AS alias_key, 'msthenewindiaassurancecoltdcoashishchauhan'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ashish gupta'::text AS alias_key, 'msthenewindiaassurancecoltdcoashishgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o bhagawana ram'::text AS alias_key, 'msthenewindiaassurancecoltdcobhagawanaram'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o bharat singh'::text AS alias_key, 'msthenewindiaassurancecoltdcobharatsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o bhavana agarwal'::text AS alias_key, 'msthenewindiaassurancecoltdcobhavanaagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o bhawna sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcobhawnasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o bishwendra choudhary'::text AS alias_key, 'msthenewindiaassurancecoltdcobishwendrachoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o charu tanwar'::text AS alias_key, 'msthenewindiaassurancecoltdcocharutanwar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o chirag sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcochiragsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o deep chand sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcodeepchandsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o deepak jain'::text AS alias_key, 'msthenewindiaassurancecoltdcodeepakjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o dileep kumar sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcodileepkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o dinesh kumar'::text AS alias_key, 'msthenewindiaassurancecoltdcodineshkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o divya kamaldhwaj'::text AS alias_key, 'msthenewindiaassurancecoltdcodivyakamaldhwaj'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o drishti jain'::text AS alias_key, 'msthenewindiaassurancecoltdcodrishtijain'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o durgashankar yadav'::text AS alias_key, 'msthenewindiaassurancecoltdcodurgashankaryadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ghan shyam meena'::text AS alias_key, 'msthenewindiaassurancecoltdcoghanshyammeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o gopal gupta'::text AS alias_key, 'msthenewindiaassurancecoltdcogopalgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o gopal krishan sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcogopalkrishansharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o harikesh meena'::text AS alias_key, 'msthenewindiaassurancecoltdcoharikeshmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o harsh kumar'::text AS alias_key, 'msthenewindiaassurancecoltdcoharshkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o harshit jain'::text AS alias_key, 'msthenewindiaassurancecoltdcoharshitjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o imran nasir khan'::text AS alias_key, 'msthenewindiaassurancecoltdcoimrannasirkhan'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o jay mankani'::text AS alias_key, 'msthenewindiaassurancecoltdcojaymankani'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o kamla sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcokamlasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o kamlesh kumar lakshakar'::text AS alias_key, 'msthenewindiaassurancecoltdcokamleshkumarlakshakar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o kanika joshi'::text AS alias_key, 'msthenewindiaassurancecoltdcokanikajoshi'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o kartike mishra'::text AS alias_key, 'msthenewindiaassurancecoltdcokartikemishra'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o kaushal sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcokaushalsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o keshav kumar pathak'::text AS alias_key, 'msthenewindiaassurancecoltdcokeshavkumarpathak'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o komal singh'::text AS alias_key, 'msthenewindiaassurancecoltdcokomalsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o krishna kant sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcokrishnakantsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o krishna singh'::text AS alias_key, 'msthenewindiaassurancecoltdcokrishnasingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o krishnapal thakur'::text AS alias_key, 'msthenewindiaassurancecoltdcokrishnapalthakur'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o lata sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcolatasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o lokesh kumar sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcolokeshkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o lucky kumar jain'::text AS alias_key, 'msthenewindiaassurancecoltdcoluckykumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o m/s bafna technovations private limited'::text AS alias_key, 'msthenewindiaassurancecoltdcomsbafnatechnovationsprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o m/s krishna hi fashion'::text AS alias_key, 'msthenewindiaassurancecoltdcomskrishnahifashion'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o m/s ramkripa ventures'::text AS alias_key, 'msthenewindiaassurancecoltdcomsramkripaventures'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o mahendra pal jat'::text AS alias_key, 'msthenewindiaassurancecoltdcomahendrapaljat'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o manish kumar jain'::text AS alias_key, 'msthenewindiaassurancecoltdcomanishkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o manish sadnani'::text AS alias_key, 'msthenewindiaassurancecoltdcomanishsadnani'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o manoj mahawar'::text AS alias_key, 'msthenewindiaassurancecoltdcomanojmahawar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o mekh ram'::text AS alias_key, 'msthenewindiaassurancecoltdcomekhram'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o mohit sahu'::text AS alias_key, 'msthenewindiaassurancecoltdcomohitsahu'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o nikita agarwal'::text AS alias_key, 'msthenewindiaassurancecoltdconikitaagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o nishchal kumar dattatreya'::text AS alias_key, 'msthenewindiaassurancecoltdconishchalkumardattatreya'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o poonam kanwar'::text AS alias_key, 'msthenewindiaassurancecoltdcopoonamkanwar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o pooran chaurasiya'::text AS alias_key, 'msthenewindiaassurancecoltdcopooranchaurasiya'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o pradeep kumar sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcopradeepkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o prashant leela'::text AS alias_key, 'msthenewindiaassurancecoltdcoprashantleela'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o prathvi raj singh'::text AS alias_key, 'msthenewindiaassurancecoltdcoprathvirajsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o pratibha kumari sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcopratibhakumarisharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o priyanka nagar'::text AS alias_key, 'msthenewindiaassurancecoltdcopriyankanagar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o rachit jain'::text AS alias_key, 'msthenewindiaassurancecoltdcorachitjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o rajendra kumhar'::text AS alias_key, 'msthenewindiaassurancecoltdcorajendrakumhar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o rakesh choudhary'::text AS alias_key, 'msthenewindiaassurancecoltdcorakeshchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o rakesh kumar sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcorakeshkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ram phool meena'::text AS alias_key, 'msthenewindiaassurancecoltdcoramphoolmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o rama tiwari'::text AS alias_key, 'msthenewindiaassurancecoltdcoramatiwari'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o rambabu sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcorambabusharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ramesh chand jain'::text AS alias_key, 'msthenewindiaassurancecoltdcorameshchandjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ramesh kumar katariya'::text AS alias_key, 'msthenewindiaassurancecoltdcorameshkumarkatariya'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ramjilal gurjar'::text AS alias_key, 'msthenewindiaassurancecoltdcoramjilalgurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ravi ranjan pathak'::text AS alias_key, 'msthenewindiaassurancecoltdcoraviranjanpathak'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ravi saini'::text AS alias_key, 'msthenewindiaassurancecoltdcoravisaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o ravi shankar sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcoravishankarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o renu shakya'::text AS alias_key, 'msthenewindiaassurancecoltdcorenushakya'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o rishabh jain'::text AS alias_key, 'msthenewindiaassurancecoltdcorishabhjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o rohit sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcorohitsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o roop chand gangwal'::text AS alias_key, 'msthenewindiaassurancecoltdcoroopchandgangwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o sachin verma'::text AS alias_key, 'msthenewindiaassurancecoltdcosachinverma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o sajan meena'::text AS alias_key, 'msthenewindiaassurancecoltdcosajanmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o saksham swami'::text AS alias_key, 'msthenewindiaassurancecoltdcosakshamswami'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o sanjay khandelwal'::text AS alias_key, 'msthenewindiaassurancecoltdcosanjaykhandelwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o sanjay kumar jarwal'::text AS alias_key, 'msthenewindiaassurancecoltdcosanjaykumarjarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o sarveshwar somani'::text AS alias_key, 'msthenewindiaassurancecoltdcosarveshwarsomani'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o sarveshwar tiwari'::text AS alias_key, 'msthenewindiaassurancecoltdcosarveshwartiwari'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o satya narayan meena'::text AS alias_key, 'msthenewindiaassurancecoltdcosatyanarayanmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o shailendra patidar'::text AS alias_key, 'msthenewindiaassurancecoltdcoshailendrapatidar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o shankar lal meena'::text AS alias_key, 'msthenewindiaassurancecoltdcoshankarlalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o shivam joshi'::text AS alias_key, 'msthenewindiaassurancecoltdcoshivamjoshi'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o shivangi'::text AS alias_key, 'msthenewindiaassurancecoltdcoshivangi'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o shivani gupta'::text AS alias_key, 'msthenewindiaassurancecoltdcoshivanigupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o suman yadav'::text AS alias_key, 'msthenewindiaassurancecoltdcosumanyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o sunil disawal'::text AS alias_key, 'msthenewindiaassurancecoltdcosunildisawal'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o supreem jain'::text AS alias_key, 'msthenewindiaassurancecoltdcosupreemjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o suresh chandra sharma'::text AS alias_key, 'msthenewindiaassurancecoltdcosureshchandrasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o surya pratap singh'::text AS alias_key, 'msthenewindiaassurancecoltdcosuryapratapsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o sushil kumar lalwani'::text AS alias_key, 'msthenewindiaassurancecoltdcosushilkumarlalwani'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o urmila devi'::text AS alias_key, 'msthenewindiaassurancecoltdcourmiladevi'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o urvashi saini'::text AS alias_key, 'msthenewindiaassurancecoltdcourvashisaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o vijay kumar'::text AS alias_key, 'msthenewindiaassurancecoltdcovijaykumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o vijay shankar meena'::text AS alias_key, 'msthenewindiaassurancecoltdcovijayshankarmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o vikram singh saini'::text AS alias_key, 'msthenewindiaassurancecoltdcovikramsinghsaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o virendra kumar gupta'::text AS alias_key, 'msthenewindiaassurancecoltdcovirendrakumargupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o yogesh kumar'::text AS alias_key, 'msthenewindiaassurancecoltdcoyogeshkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'm/s the new india assurance co.ltd c/o yogesh tailor'::text AS alias_key, 'msthenewindiaassurancecoltdcoyogeshtailor'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o abhishek sharma'::text AS alias_key, 'msunitedindiainsurancecoltdcoabhisheksharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd'::text AS alias_key, 'unitedindiainsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o alka sharma'::text AS alias_key, 'msunitedindiainsurancecoltdcoalkasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o ankit mehar'::text AS alias_key, 'msunitedindiainsurancecoltdcoankitmehar'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o armender kaur'::text AS alias_key, 'msunitedindiainsurancecoltdcoarmenderkaur'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o arvind kumar agarwal'::text AS alias_key, 'msunitedindiainsurancecoltdcoarvindkumaragarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o babu lal meena'::text AS alias_key, 'msunitedindiainsurancecoltdcobabulalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o bhanwar lal sharma'::text AS alias_key, 'msunitedindiainsurancecoltdcobhanwarlalsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o gajendra jangid'::text AS alias_key, 'msunitedindiainsurancecoltdcogajendrajangid'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o govind kumar saxena'::text AS alias_key, 'msunitedindiainsurancecoltdcogovindkumarsaxena'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o govind ram meena'::text AS alias_key, 'msunitedindiainsurancecoltdcogovindrammeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o hari dwar nehra'::text AS alias_key, 'msunitedindiainsurancecoltdcoharidwarnehra'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o hemant singh dangwal'::text AS alias_key, 'msunitedindiainsurancecoltdcohemantsinghdangwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o k. p. nishanth'::text AS alias_key, 'msunitedindiainsurancecoltdcokpnishanth'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o manish sharma'::text AS alias_key, 'msunitedindiainsurancecoltdcomanishsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o mayank mamodia'::text AS alias_key, 'msunitedindiainsurancecoltdcomayankmamodia'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o neha shrivastava'::text AS alias_key, 'msunitedindiainsurancecoltdconehashrivastava'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o ravi todwal'::text AS alias_key, 'msunitedindiainsurancecoltdcoravitodwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o robin singh'::text AS alias_key, 'msunitedindiainsurancecoltdcorobinsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o saurabh kumar'::text AS alias_key, 'msunitedindiainsurancecoltdcosaurabhkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o sulochana jain'::text AS alias_key, 'msunitedindiainsurancecoltdcosulochanajain'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'm/s united india insurance co.ltd c/o sunil kumar gaur'::text AS alias_key, 'msunitedindiainsurancecoltdcosunilkumargaur'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o  aalind nag'::text AS alias_key, 'msuniversalsompogeneralinscoltdcoaalindnag'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general ins.co.ltd'::text AS alias_key, 'universalsompogeneralinscoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o ajay pareek'::text AS alias_key, 'msuniversalsompogeneralinscoltdcoajaypareek'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o ashish kumar singh'::text AS alias_key, 'msuniversalsompogeneralinscoltdcoashishkumarsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o ashish nayyar'::text AS alias_key, 'msuniversalsompogeneralinscoltdcoashishnayyar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o chandu lal jangid'::text AS alias_key, 'msuniversalsompogeneralinscoltdcochandulaljangid'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o jyoti sahu'::text AS alias_key, 'msuniversalsompogeneralinscoltdcojyotisahu'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o krishan kumawat'::text AS alias_key, 'msuniversalsompogeneralinscoltdcokrishankumawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o lokesh kumar yadav'::text AS alias_key, 'msuniversalsompogeneralinscoltdcolokeshkumaryadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o piyush kumar jain'::text AS alias_key, 'msuniversalsompogeneralinscoltdcopiyushkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o pradeep kumar'::text AS alias_key, 'msuniversalsompogeneralinscoltdcopradeepkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o rahul sharma'::text AS alias_key, 'msuniversalsompogeneralinscoltdcorahulsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o saket'::text AS alias_key, 'msuniversalsompogeneralinscoltdcosaket'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o surendra singh rajawat'::text AS alias_key, 'msuniversalsompogeneralinscoltdcosurendrasinghrajawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o ummed singh'::text AS alias_key, 'msuniversalsompogeneralinscoltdcoummedsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'm/s universal sompo general ins.co.ltd c/o yuvraj sisodia'::text AS alias_key, 'msuniversalsompogeneralinscoltdcoyuvrajsisodia'::text AS alias_key_compact
  UNION ALL
  SELECT 'Magma General'::text AS display_name, 'magma'::text AS alias_key, 'magma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Magma General'::text AS display_name, 'magma general'::text AS alias_key, 'magmageneral'::text AS alias_key_compact
  UNION ALL
  SELECT 'Magma General'::text AS display_name, 'magma general insurance'::text AS alias_key, 'magmageneralinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'Magma General'::text AS display_name, 'magma general insurance limited'::text AS alias_key, 'magmageneralinsurancelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Magma General'::text AS display_name, 'magma general insurance limited c/o rishi singhal'::text AS alias_key, 'magmageneralinsurancelimitedcorishisinghal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Magma General'::text AS display_name, 'magma general insurance ltd c/o bharat lal nagar'::text AS alias_key, 'magmageneralinsuranceltdcobharatlalnagar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Magma General'::text AS display_name, 'magma general insurance ltd'::text AS alias_key, 'magmageneralinsuranceltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Magma General'::text AS display_name, 'magma general insurance ltd c/o nanji lal meena'::text AS alias_key, 'magmageneralinsuranceltdconanjilalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Magma General'::text AS display_name, 'magma general insurance ltd c/o prajapati dipakkumar maganbhai'::text AS alias_key, 'magmageneralinsuranceltdcoprajapatidipakkumarmaganbhai'::text AS alias_key_compact
  UNION ALL
  SELECT 'Magma General'::text AS display_name, 'magma hdi'::text AS alias_key, 'magmahdi'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance'::text AS alias_key, 'nationalinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance co. ltd.'::text AS alias_key, 'nationalinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance co. ltd. c/o arvind kumar jain'::text AS alias_key, 'nationalinsurancecoltdcoarvindkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance co. ltd. c/o bhanu bhusan parashar'::text AS alias_key, 'nationalinsurancecoltdcobhanubhusanparashar'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance co. ltd. c/o m/s apk fintech private limited'::text AS alias_key, 'nationalinsurancecoltdcomsapkfintechprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance co. ltd. c/o mahesh kumar yadav'::text AS alias_key, 'nationalinsurancecoltdcomaheshkumaryadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance co. ltd. c/o mukul raj'::text AS alias_key, 'nationalinsurancecoltdcomukulraj'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o arpit jain'::text AS alias_key, 'nationalinsurancecompanylimitedcoarpitjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited'::text AS alias_key, 'nationalinsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o ashish saini'::text AS alias_key, 'nationalinsurancecompanylimitedcoashishsaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o hemantika gupta'::text AS alias_key, 'nationalinsurancecompanylimitedcohemantikagupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o himanshu parashar'::text AS alias_key, 'nationalinsurancecompanylimitedcohimanshuparashar'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o indraj choudhary'::text AS alias_key, 'nationalinsurancecompanylimitedcoindrajchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o mohammad tashalim'::text AS alias_key, 'nationalinsurancecompanylimitedcomohammadtashalim'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o neelam chauhan'::text AS alias_key, 'nationalinsurancecompanylimitedconeelamchauhan'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o rahul singh thakur'::text AS alias_key, 'nationalinsurancecompanylimitedcorahulsinghthakur'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o rohit khandelwal'::text AS alias_key, 'nationalinsurancecompanylimitedcorohitkhandelwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o vikram kumar bunkar'::text AS alias_key, 'nationalinsurancecompanylimitedcovikramkumarbunkar'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o vikram singh sisodiya'::text AS alias_key, 'nationalinsurancecompanylimitedcovikramsinghsisodiya'::text AS alias_key_compact
  UNION ALL
  SELECT 'National Insurance'::text AS display_name, 'national insurance company limited c/o yograj arora'::text AS alias_key, 'nationalinsurancecompanylimitedcoyograjarora'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'new india'::text AS alias_key, 'newindia'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'oriental'::text AS alias_key, 'oriental'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'oriental insurance'::text AS alias_key, 'orientalinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'oriental insurance co. ltd.'::text AS alias_key, 'orientalinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Reliance General'::text AS display_name, 'reliance general'::text AS alias_key, 'reliancegeneral'::text AS alias_key_compact
  UNION ALL
  SELECT 'Reliance General'::text AS display_name, 'reliance group'::text AS alias_key, 'reliancegroup'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'royal sundaram'::text AS alias_key, 'royalsundaram'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'royal sundaram g.'::text AS alias_key, 'royalsundaramg'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'royal sundaram general insurance co. ltd'::text AS alias_key, 'royalsundaramgeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Royal Sundaram'::text AS display_name, 'royal sundaram general insurnce company limited'::text AS alias_key, 'royalsundaramgeneralinsurncecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'sbi'::text AS alias_key, 'sbi'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'sbi general'::text AS alias_key, 'sbigeneral'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'sbi general insurance'::text AS alias_key, 'sbigeneralinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'sbi general insurance company limited'::text AS alias_key, 'sbigeneralinsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'SBI General'::text AS display_name, 'sbi genreal'::text AS alias_key, 'sbigenreal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram'::text AS alias_key, 'shriram'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general'::text AS alias_key, 'shriramgeneral'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance'::text AS alias_key, 'shriramgeneralinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance  co. ltd.'::text AS alias_key, 'shriramgeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance co. ltd.'::text AS alias_key, 'shriramgeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance company limited c/o chandan sen'::text AS alias_key, 'shriramgeneralinsurancecompanylimitedcochandansen'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance company limited'::text AS alias_key, 'shriramgeneralinsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance company limited c/o rajkamal mondal'::text AS alias_key, 'shriramgeneralinsurancecompanylimitedcorajkamalmondal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance company limited c/o rakesh pansari'::text AS alias_key, 'shriramgeneralinsurancecompanylimitedcorakeshpansari'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance company limited c/o ramswarop jat'::text AS alias_key, 'shriramgeneralinsurancecompanylimitedcoramswaropjat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance company limited c/o ritu sharma'::text AS alias_key, 'shriramgeneralinsurancecompanylimitedcoritusharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance company limited c/o satish kumar sahu'::text AS alias_key, 'shriramgeneralinsurancecompanylimitedcosatishkumarsahu'::text AS alias_key_compact
  UNION ALL
  SELECT 'Shriram General'::text AS display_name, 'shriram general insurance company limited c/o shankar lal meena'::text AS alias_key, 'shriramgeneralinsurancecompanylimitedcoshankarlalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata  aig'::text AS alias_key, 'tataaig'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig'::text AS alias_key, 'tataaig'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance  co. ltd.'::text AS alias_key, 'tataaiggeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance co. ltd.'::text AS alias_key, 'tataaiggeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited'::text AS alias_key, 'tataaiggeneralinsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o  subhash chandra sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosubhashchandrasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o aaditya garg'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoaadityagarg'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o aakanksha saxena'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoaakankshasaxena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o aashish kumar jain'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoaashishkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o abhimanu kumar arora'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoabhimanukumararora'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o abhinesh tambi'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoabhineshtambi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o abhishek gupta'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoabhishekgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o aditya kumar sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoadityakumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o aditya sanjiv khandelwal'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoadityasanjivkhandelwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ajeet narayansingh meena'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoajeetnarayansinghmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o akshat singhal'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoakshatsinghal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o aman goyal'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoamangoyal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ambika sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoambikasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o amit kumar thakore'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoamitkumarthakore'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o anil bhargava'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoanilbhargava'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o anil choudhary'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoanilchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o anjali vijay'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoanjalivijay'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o anju biraniya'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoanjubiraniya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o anju meena'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoanjumeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ankita sangwan'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoankitasangwan'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o arvind kabra'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoarvindkabra'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ashok'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoashok'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ashok kumar sain'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoashokkumarsain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ashutosh pratap singh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoashutoshpratapsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o balbir singh pachar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcobalbirsinghpachar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o banwari lal'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcobanwarilal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o brajesh kumar prajapati'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcobrajeshkumarprajapati'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o chetan kumar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcochetankumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o chetan kumar shilu'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcochetankumarshilu'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o deepika sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcodeepikasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o devenarayan gurjar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcodevenarayangurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o devendra kumar pandey'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcodevendrakumarpandey'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o devraj singh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcodevrajsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o dhananjay kumar singh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcodhananjaykumarsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o dhwani m patel'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcodhwanimpatel'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o dropadi fulwariya'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcodropadifulwariya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o gajendra mukhija'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcogajendramukhija'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o gajendra singh rajawat'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcogajendrasinghrajawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o gaurav verma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcogauravverma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ghanshyam mali'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoghanshyammali'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o govind agarwal'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcogovindagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o hanuman sahai sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcohanumansahaisharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o hare krishna movement jaipur'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoharekrishnamovementjaipur'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o hariom meena'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcohariommeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o hemant mittal'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcohemantmittal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o indraj'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoindraj'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o jai kumar ramchandani'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcojaikumarramchandani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o jitendra kumar singh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcojitendrakumarsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o jitendra singh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcojitendrasingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o jyoti surana'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcojyotisurana'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o kailash chand jangid'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokailashchandjangid'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o kamalesh kumar sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokamaleshkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o kamlesh kumar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokamleshkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o kanta chugh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokantachugh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o kapil sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokapilsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o karishma hada'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokarishmahada'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o khemraj gupta'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokhemrajgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o khushboo kumari singh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokhushbookumarisingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o krishan kumar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokrishankumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o kuldeep choudhary'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokuldeepchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o kunal khadoliya'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokunalkhadoliya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o kundan lal shankar vasdhani'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokundanlalshankarvasdhani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o kushagra choudhary'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcokushagrachoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o lavesh kumar sain'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcolaveshkumarsain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s 4c innovations india pvt ltd'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoms4cinnovationsindiapvtltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s ark autocorp private limited'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomsarkautocorpprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s better choice bangles'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomsbetterchoicebangles'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s ezekeb mobility private limited'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomsezekebmobilityprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s gajanan towers private limited'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomsgajanantowersprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s hero motocorp limited'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomsheromotocorplimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s kanta textile'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomskantatextile'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s neelkanth gum and chemicals'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomsneelkanthgumandchemicals'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s nmnc designs'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomsnmncdesigns'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s nmnc designs private limited'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomsnmncdesignsprivatelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o m/s the osg build infra project pvt ltd'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomstheosgbuildinfraprojectpvtltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o madan mohan sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomadanmohansharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o madhu baheti'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomadhubaheti'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o manish kumar khandel'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomanishkumarkhandel'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o manish manwani'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomanishmanwani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o manisha gupta'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomanishagupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o manohar lal bairwa'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomanoharlalbairwa'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o manoj kumar saharia'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomanojkumarsaharia'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o mayank kumar jain'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomayankkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o meena rajawat'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomeenarajawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o minaxi'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcominaxi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o monika meena'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomonikameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o mukesh kumar bansal'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomukeshkumarbansal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o munesh kumar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcomuneshkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o narendra singh kiledar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedconarendrasinghkiledar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o narpat singh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedconarpatsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o neha sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedconehasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o nimish sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedconimishsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o nishant jha'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedconishantjha'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o nitin kumar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedconitinkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o parasram meena'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoparasrammeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o pawan kumar sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcopawankumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o piyush joshi'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcopiyushjoshi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o piyush sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcopiyushsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o poulami dalapati'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcopoulamidalapati'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o pramod gurjar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcopramodgurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o priyal jain'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcopriyaljain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o puran mal choudhary'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcopuranmalchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o purushottam nagar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcopurushottamnagar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o purvi bhardwaj'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcopurvibhardwaj'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rachna verma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorachnaverma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rahul choudhary'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorahulchoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o raj kumari sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajkumarisharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajat jain'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajatjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajendra kumar sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajendrakumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajendra kuri'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajendrakuri'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajendra prasad sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajendraprasadsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajendra singh sisodia'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajendrasinghsisodia'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajesh kumar rawat'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajeshkumarrawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajesh kumar vaishnav'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajeshkumarvaishnav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajesh kumar yadav'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajeshkumaryadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajesh singh gaud'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajeshsinghgaud'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajeshwari devi'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajeshwaridevi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rajveer singh gour'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorajveersinghgour'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rakesh kumar sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorakeshkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rakhi gupta'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorakhigupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ram kumar prasad'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoramkumarprasad'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ramhari meena'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoramharimeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ramhat meena'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoramhatmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ramji lal yadav'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoramjilalyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ramsharan singh naruka'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoramsharansinghnaruka'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ravi prakash saini'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoraviprakashsaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ravikant sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoravikantsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o reena meena'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoreenameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o reena verma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoreenaverma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o rekha sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorekhasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o runa paul'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcorunapaul'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sachin bainiwal'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosachinbainiwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sahab singh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosahabsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sajjan singh sisodia'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosajjansinghsisodia'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sanjay bagada'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosanjaybagada'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sanjay gurnani'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosanjaygurnani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sarthak jain'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosarthakjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sarvesh katta'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosarveshkatta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o satya prakash sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosatyaprakashsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o shaitan singh meena'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoshaitansinghmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sharwan lal sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosharwanlalsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o shivam anand'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoshivamanand'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o shri prabha singh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoshriprabhasingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o shweta upamanyu'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoshwetaupamanyu'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sitaram kumawat'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcositaramkumawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sourabh gupta'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosourabhgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sudhir kumar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosudhirkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o suneel patel'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosuneelpatel'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sunil sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosunilsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sunil yadav'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosunilyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o sushila choudhary'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcosushilachoudhary'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o swati kewlani'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoswatikewlani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o tarini prasad pani'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcotariniprasadpani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o ujjwal agarwal'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoujjwalagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o uma modi'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoumamodi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o umang sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoumangsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o utkarsh soni'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoutkarshsoni'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o vijay singh'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcovijaysingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o vinayak gupta'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcovinayakgupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o virendra kumar'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcovirendrakumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o vishal vyas'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcovishalvyas'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o vivek kejriwal'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcovivekkejriwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o waribam ranjeeta'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcowaribamranjeeta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o yash sharma'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoyashsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o yashu bhardwaj'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoyashubhardwaj'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o yogendra singh naruka'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoyogendrasinghnaruka'::text AS alias_key_compact
  UNION ALL
  SELECT 'Tata AIG'::text AS display_name, 'tata aig general insurance company limited c/o yogesh kumar jain'::text AS alias_key, 'tataaiggeneralinsurancecompanylimitedcoyogeshkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'the new  india'::text AS alias_key, 'thenewindia'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'the new india'::text AS alias_key, 'thenewindia'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'the new india assurance'::text AS alias_key, 'thenewindiaassurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'new india assurance'::text AS alias_key, 'newindiaassurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'the new india assurance co. ltd.'::text AS alias_key, 'thenewindiaassurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'new india assurance co. ltd.'::text AS alias_key, 'newindiaassurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'the new india assurance co.ltd'::text AS alias_key, 'thenewindiaassurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'the new india assurance company limited'::text AS alias_key, 'thenewindiaassurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'new india assurance company limited'::text AS alias_key, 'newindiaassurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'the new indian'::text AS alias_key, 'thenewindian'::text AS alias_key_compact
  UNION ALL
  SELECT 'New India'::text AS display_name, 'new indian'::text AS alias_key, 'newindian'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental'::text AS alias_key, 'theoriental'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance'::text AS alias_key, 'theorientalinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o  sohan lal bairwa'::text AS alias_key, 'theorientalinsurancecompanylimitedcosohanlalbairwa'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'oriental insurance company limited'::text AS alias_key, 'orientalinsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o anita gupta'::text AS alias_key, 'theorientalinsurancecompanylimitedcoanitagupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o ankit jain'::text AS alias_key, 'theorientalinsurancecompanylimitedcoankitjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o arvind kumar regar'::text AS alias_key, 'theorientalinsurancecompanylimitedcoarvindkumarregar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o ashish bhushan'::text AS alias_key, 'theorientalinsurancecompanylimitedcoashishbhushan'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o banwari lal bairwa'::text AS alias_key, 'theorientalinsurancecompanylimitedcobanwarilalbairwa'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o dashrath lal verma'::text AS alias_key, 'theorientalinsurancecompanylimitedcodashrathlalverma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o gaurav tiwari'::text AS alias_key, 'theorientalinsurancecompanylimitedcogauravtiwari'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o girdhari lal meena'::text AS alias_key, 'theorientalinsurancecompanylimitedcogirdharilalmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o harsh nogiya'::text AS alias_key, 'theorientalinsurancecompanylimitedcoharshnogiya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o jai singh'::text AS alias_key, 'theorientalinsurancecompanylimitedcojaisingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o kamal nayan pandiya'::text AS alias_key, 'theorientalinsurancecompanylimitedcokamalnayanpandiya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o keshav singh chauhan'::text AS alias_key, 'theorientalinsurancecompanylimitedcokeshavsinghchauhan'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o kritika gupta'::text AS alias_key, 'theorientalinsurancecompanylimitedcokritikagupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o lalit ramani'::text AS alias_key, 'theorientalinsurancecompanylimitedcolalitramani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o m/s smart labels packaging llp'::text AS alias_key, 'theorientalinsurancecompanylimitedcomssmartlabelspackagingllp'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o mahendra kumar mathuria'::text AS alias_key, 'theorientalinsurancecompanylimitedcomahendrakumarmathuria'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o mahendra meena'::text AS alias_key, 'theorientalinsurancecompanylimitedcomahendrameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o manju kanwar'::text AS alias_key, 'theorientalinsurancecompanylimitedcomanjukanwar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o manmohan mourya'::text AS alias_key, 'theorientalinsurancecompanylimitedcomanmohanmourya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o munesh kairon'::text AS alias_key, 'theorientalinsurancecompanylimitedcomuneshkairon'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o narendra kasliwal'::text AS alias_key, 'theorientalinsurancecompanylimitedconarendrakasliwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o naveen kumar jain'::text AS alias_key, 'theorientalinsurancecompanylimitedconaveenkumarjain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o nitesh kumar sharma'::text AS alias_key, 'theorientalinsurancecompanylimitedconiteshkumarsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o poonam kulhari'::text AS alias_key, 'theorientalinsurancecompanylimitedcopoonamkulhari'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o pravin subhash navkar'::text AS alias_key, 'theorientalinsurancecompanylimitedcopravinsubhashnavkar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o preeti gupta'::text AS alias_key, 'theorientalinsurancecompanylimitedcopreetigupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o preeti meena'::text AS alias_key, 'theorientalinsurancecompanylimitedcopreetimeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o premlata meena'::text AS alias_key, 'theorientalinsurancecompanylimitedcopremlatameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o pushpak kumar dhakar'::text AS alias_key, 'theorientalinsurancecompanylimitedcopushpakkumardhakar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o ramesh gurjar'::text AS alias_key, 'theorientalinsurancecompanylimitedcorameshgurjar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o ramesh kumahar'::text AS alias_key, 'theorientalinsurancecompanylimitedcorameshkumahar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o ramgopal agarwal'::text AS alias_key, 'theorientalinsurancecompanylimitedcoramgopalagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o ravi raj'::text AS alias_key, 'theorientalinsurancecompanylimitedcoraviraj'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o ravi yogi'::text AS alias_key, 'theorientalinsurancecompanylimitedcoraviyogi'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o ritu bhatnagar'::text AS alias_key, 'theorientalinsurancecompanylimitedcoritubhatnagar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o robin prakash'::text AS alias_key, 'theorientalinsurancecompanylimitedcorobinprakash'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o sanjay dutt'::text AS alias_key, 'theorientalinsurancecompanylimitedcosanjaydutt'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o sanjay dutt sharma'::text AS alias_key, 'theorientalinsurancecompanylimitedcosanjayduttsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o sanjukta kumari'::text AS alias_key, 'theorientalinsurancecompanylimitedcosanjuktakumari'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o simran kaur'::text AS alias_key, 'theorientalinsurancecompanylimitedcosimrankaur'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o sonam yadav'::text AS alias_key, 'theorientalinsurancecompanylimitedcosonamyadav'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o sonu kumar'::text AS alias_key, 'theorientalinsurancecompanylimitedcosonukumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o usha mukesh sikhwal'::text AS alias_key, 'theorientalinsurancecompanylimitedcoushamukeshsikhwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o varsha meena'::text AS alias_key, 'theorientalinsurancecompanylimitedcovarshameena'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o vikram singh'::text AS alias_key, 'theorientalinsurancecompanylimitedcovikramsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o vishal ganwani'::text AS alias_key, 'theorientalinsurancecompanylimitedcovishalganwani'::text AS alias_key_compact
  UNION ALL
  SELECT 'Oriental Insurance'::text AS display_name, 'the oriental insurance company limited c/o vishal kumar'::text AS alias_key, 'theorientalinsurancecompanylimitedcovishalkumar'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india'::text AS alias_key, 'unitedindia'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance  co. ltd.'::text AS alias_key, 'unitedindiainsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co. ltd.'::text AS alias_key, 'unitedindiainsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o  m/s cad max consultancy pvt ltd'::text AS alias_key, 'unitedindiainsurancecoltdcomscadmaxconsultancypvtltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o abhinav kumar gupta'::text AS alias_key, 'unitedindiainsurancecoltdcoabhinavkumargupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o deekshant hada'::text AS alias_key, 'unitedindiainsurancecoltdcodeekshanthada'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o ghanshyam sharma'::text AS alias_key, 'unitedindiainsurancecoltdcoghanshyamsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o himank maan'::text AS alias_key, 'unitedindiainsurancecoltdcohimankmaan'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o jaswant meena'::text AS alias_key, 'unitedindiainsurancecoltdcojaswantmeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o m/s au small finance bank ltd'::text AS alias_key, 'unitedindiainsurancecoltdcomsausmallfinancebankltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o m/s j s cables'::text AS alias_key, 'unitedindiainsurancecoltdcomsjscables'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o moti lal sharma'::text AS alias_key, 'unitedindiainsurancecoltdcomotilalsharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o purshottam'::text AS alias_key, 'unitedindiainsurancecoltdcopurshottam'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o rajat singh'::text AS alias_key, 'unitedindiainsurancecoltdcorajatsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o rashmi sharma'::text AS alias_key, 'unitedindiainsurancecoltdcorashmisharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance co.ltd c/o sonu meena'::text AS alias_key, 'unitedindiainsurancecoltdcosonumeena'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance company limited'::text AS alias_key, 'unitedindiainsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'United India'::text AS display_name, 'united india insurance ltd pvt'::text AS alias_key, 'unitedindiainsuranceltdpvt'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo'::text AS alias_key, 'universalsompo'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance'::text AS alias_key, 'universalsompogeneralinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance  co. ltd.'::text AS alias_key, 'universalsompogeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance co. ltd.'::text AS alias_key, 'universalsompogeneralinsurancecoltd'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance company limited c/o harinarayan kumawat'::text AS alias_key, 'universalsompogeneralinsurancecompanylimitedcoharinarayankumawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance company limited'::text AS alias_key, 'universalsompogeneralinsurancecompanylimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance company limited c/o kanti chandra sharma'::text AS alias_key, 'universalsompogeneralinsurancecompanylimitedcokantichandrasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance company limited c/o karishma jain'::text AS alias_key, 'universalsompogeneralinsurancecompanylimitedcokarishmajain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance company limited c/o manish rawat'::text AS alias_key, 'universalsompogeneralinsurancecompanylimitedcomanishrawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance company limited c/o narendra singh khatana'::text AS alias_key, 'universalsompogeneralinsurancecompanylimitedconarendrasinghkhatana'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance company limited c/o prabhu dayal kasana'::text AS alias_key, 'universalsompogeneralinsurancecompanylimitedcoprabhudayalkasana'::text AS alias_key_compact
  UNION ALL
  SELECT 'Universal Sompo'::text AS display_name, 'universal sompo general insurance company limited c/o sarvagya jain'::text AS alias_key, 'universalsompogeneralinsurancecompanylimitedcosarvagyajain'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno'::text AS alias_key, 'zuno'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general'::text AS alias_key, 'zunogeneral'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance'::text AS alias_key, 'zunogeneralinsurance'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance limited'::text AS alias_key, 'zunogeneralinsurancelimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance limited c/o abhishek maru'::text AS alias_key, 'zunogeneralinsurancelimitedcoabhishekmaru'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance limited c/o charanjeet singh'::text AS alias_key, 'zunogeneralinsurancelimitedcocharanjeetsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance limited c/o dheeraj agarwal'::text AS alias_key, 'zunogeneralinsurancelimitedcodheerajagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance limited c/o dinesh singh karnawat'::text AS alias_key, 'zunogeneralinsurancelimitedcodineshsinghkarnawat'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance limited c/o poonam kumari saini'::text AS alias_key, 'zunogeneralinsurancelimitedcopoonamkumarisaini'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance limited c/o rounak mohapatra'::text AS alias_key, 'zunogeneralinsurancelimitedcorounakmohapatra'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance limited c/o shubham mundra'::text AS alias_key, 'zunogeneralinsurancelimitedcoshubhammundra'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance limited c/o tushar gupta'::text AS alias_key, 'zunogeneralinsurancelimitedcotushargupta'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zuno'::text AS display_name, 'zuno general insurance limited c/o vaibhav agarwal'::text AS alias_key, 'zunogeneralinsurancelimitedcovaibhavagarwal'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'zurich kotak'::text AS alias_key, 'zurichkotak'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'zurich kotak general insurance company (india) limited c/o ankish mathur'::text AS alias_key, 'zurichkotakgeneralinsurancecompanyindialimitedcoankishmathur'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'zurich kotak general insurance company (india) limited'::text AS alias_key, 'zurichkotakgeneralinsurancecompanyindialimited'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'zurich kotak general insurance company (india) limited c/o kamal kishore aludiya'::text AS alias_key, 'zurichkotakgeneralinsurancecompanyindialimitedcokamalkishorealudiya'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'zurich kotak general insurance company (india) limited c/o karishma sharma'::text AS alias_key, 'zurichkotakgeneralinsurancecompanyindialimitedcokarishmasharma'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'zurich kotak general insurance company (india) limited c/o m/s shree geeta industries'::text AS alias_key, 'zurichkotakgeneralinsurancecompanyindialimitedcomsshreegeetaindustries'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'zurich kotak general insurance company (india) limited c/o satish kumar khurana'::text AS alias_key, 'zurichkotakgeneralinsurancecompanyindialimitedcosatishkumarkhurana'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'zurich kotak general insurance company (india) limited c/o vishvesh pratap singh'::text AS alias_key, 'zurichkotakgeneralinsurancecompanyindialimitedcovishveshpratapsingh'::text AS alias_key_compact
  UNION ALL
  SELECT 'Zurich Kotak'::text AS display_name, 'zurik kotak'::text AS alias_key, 'zurikkotak'::text AS alias_key_compact
) s
JOIN public.settings_insurance_companies c ON lower(btrim(c.display_name)) = lower(btrim(s.display_name))
ON CONFLICT (alias_key) DO NOTHING;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM public.bodyshop_repair_cards ORDER BY id LOOP
    PERFORM public.refresh_bodyshop_insurer_identity(r.id);
  END LOOP;
END $$;

